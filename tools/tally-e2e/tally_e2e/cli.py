from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

from .bridge import E2EBridgeServer
from .config_loader import load_config
from .layer1 import run_layer1
from .layer1_light import run_layer1_light
from .layer2 import run_layer2
from .live_gt import extract_live_ground_truth
from .lifecycle import (
    ManagedProcess,
    run_seed,
    start_nela,
    start_tally,
    wait_tally_ready,
    wait_vite_ready,
)
from .paths import REPORTS_DIR
from .report import build_report
from .tally_http import tally_http_ready


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="tally_e2e",
        description="NELA × Tally hybrid E2E orchestrator",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    run_p = sub.add_parser("run", help="Full hybrid E2E run")
    run_p.add_argument("--config", type=Path, default=None)
    run_p.add_argument("--company", default=None)
    run_p.add_argument("--scenario", default=None)
    run_p.add_argument("--scale", default=None)
    run_p.add_argument("--skip-seed", action="store_true")
    run_p.add_argument("--skip-layer1", action="store_true")
    run_p.add_argument("--skip-layer2", action="store_true")
    run_p.add_argument("--skip-nela", action="store_true", help="Skip NELA launch (Layer2 needs bridge)")
    run_p.add_argument(
        "--light",
        action="store_true",
        help="Low-memory mode: skip seed push if books exist, skip NELA launch + Layer2/Playwright",
    )
    run_p.add_argument("--kill-tally", action="store_true")
    run_p.add_argument("--keep-nela", action="store_true")

    pre = sub.add_parser("preflight", help="Check Tally/Wine/NELA paths without running tests")
    pre.add_argument("--config", type=Path, default=None)

    args = parser.parse_args(argv)
    cfg = load_config(getattr(args, "config", None))

    if args.cmd == "preflight":
        return cmd_preflight(cfg)

    if args.cmd == "run":
        if args.company:
            cfg.company = args.company
        if args.scenario:
            cfg.scenario = args.scenario
        if args.scale:
            cfg.scale = args.scale
        skip_seed = args.skip_seed
        skip_layer2 = args.skip_layer2
        skip_nela = args.skip_nela
        light = bool(args.light)
        if light:
            # Avoid tauri:dev / Playwright / cargo / large seed — Cursor-friendly.
            skip_seed = True
            skip_layer2 = True
            skip_nela = True
        return cmd_run(
            cfg,
            skip_seed=skip_seed,
            skip_layer1=args.skip_layer1,
            skip_layer2=skip_layer2,
            skip_nela=skip_nela,
            kill_tally=args.kill_tally,
            keep_nela=args.keep_nela,
            light=light,
        )
    return 1


def cmd_preflight(cfg) -> int:
    checks = {
        "tally_exe_exists": cfg.tally_exe.is_file(),
        "wine_prefix_exists": cfg.wine_prefix.is_dir(),
        "nela_cwd_exists": cfg.nela_cwd.is_dir(),
        "tally_seed_cwd_exists": cfg.tally_seed_cwd.is_dir(),
        "tally_http_ready": tally_http_ready(cfg.host, cfg.port),
        "cargo": shutil.which("cargo") is not None,
        "npm": shutil.which("npm") is not None,
        "wine": shutil.which("wine") is not None,
    }
    ready = (
        checks["nela_cwd_exists"]
        and checks["tally_seed_cwd_exists"]
        and checks["tally_exe_exists"]
        and checks["cargo"]
        and checks["npm"]
    )
    print(json.dumps({"ok": ready, "checks": checks}, indent=2))
    return 0 if ready else 1


def cmd_run(
    cfg,
    *,
    skip_seed: bool,
    skip_layer1: bool,
    skip_layer2: bool,
    skip_nela: bool,
    kill_tally: bool,
    keep_nela: bool,
    light: bool = False,
) -> int:
    started = time.time()
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    run_dir = REPORTS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    logs = run_dir / "logs"
    logs.mkdir(exist_ok=True)

    setup: dict = {"ok": True, "run_id": run_id, "run_dir": str(run_dir)}
    tally_proc: ManagedProcess | None = None
    nela_proc: ManagedProcess | None = None
    bridge: E2EBridgeServer | None = None
    layer1 = None
    layer2 = None
    seed_dir = run_dir / "seed"

    try:
        # 1) Tally
        try:
            tally_proc = start_tally(cfg, logs)
            setup["tally_started"] = tally_proc is not None
            wait_tally_ready(cfg)
            setup["tally_http"] = True
        except Exception as e:
            setup["ok"] = False
            setup["tally_http"] = False
            setup["tally_error"] = str(e)
            build_report(cfg, run_dir, setup=setup, layer1=None, layer2=None, duration_sec=time.time() - started)
            print(json.dumps({"ok": False, "setup": setup, "report": str(run_dir / "report.md")}, indent=2))
            return 2

        # 2) Seed
        try:
            if skip_seed:
                if not light:
                    run_seed(cfg, seed_dir, skip_push=True)
                setup["seed"] = "skipped_push" if not light else "skipped"
            else:
                seed_result = run_seed(cfg, seed_dir, skip_push=False)
                setup["seed"] = "ok"
                (run_dir / "seed_result.json").write_text(
                    json.dumps(seed_result, indent=2), encoding="utf-8"
                )
        except Exception as e:
            setup["ok"] = False
            setup["seed"] = f"fail: {e}"
            build_report(cfg, run_dir, setup=setup, layer1=None, layer2=None, duration_sec=time.time() - started)
            print(json.dumps({"ok": False, "setup": setup, "report": str(run_dir / "report.md")}, indent=2))
            return 3

        # Ground-truth hints from plan_summary
        gt: dict = {}
        plan_path = seed_dir / "plan_summary.json"
        if plan_path.is_file():
            gt = json.loads(plan_path.read_text(encoding="utf-8"))
            stats = gt.get("stats") or {}
            gt_flat = {
                "n_vouchers": stats.get("n_vouchers"),
                "n_ledgers": stats.get("n_ledgers"),
                "sales_count": (stats.get("by_type") or {}).get("Sales"),
                "open_ar_sample": stats.get("open_ar_sample") or [],
            }
            gt.update(gt_flat)

        # 3) Layer 1 (does not need NELA UI)
        if not skip_layer1:
            if light:
                layer1 = run_layer1_light(cfg, run_dir / "layer1")
                setup["layer1_mode"] = "light_python"
            else:
                layer1 = run_layer1(
                    cfg,
                    run_dir / "layer1",
                    seed_dir if seed_dir.is_dir() else None,
                )
                setup["layer1_mode"] = "rust_cargo"
            setup["layer1"] = "ok" if layer1.get("ok") else "fail"
        else:
            setup["layer1"] = "skipped"
            layer1 = {"ok": True, "cases": [], "passed": 0, "failed": 0, "skipped": 0}

        # 4) Live ground-truth (prefer Layer 1 Rust snapshot; fallback to direct Tally XML)
        live_gt = dict((layer1 or {}).get("ground_truth") or {})
        if not live_gt and not light:
            live_gt = extract_live_ground_truth(cfg)
        if live_gt:
            gt.update(live_gt)
            setup["ground_truth_source"] = (
                "layer1_rust"
                if (layer1 or {}).get("ground_truth")
                else "live_tally_xml"
            )
            (run_dir / "live_ground_truth.json").write_text(
                json.dumps(live_gt, indent=2), encoding="utf-8"
            )

        # 5) Bridge + NELA for Layer 2
        if not skip_layer2:
            bridge = E2EBridgeServer(cfg.e2e_bridge_host, cfg.e2e_bridge_port)
            bridge.start()
            setup["bridge"] = f"{cfg.e2e_bridge_host}:{cfg.e2e_bridge_port}"

            if not skip_nela:
                nela_proc = start_nela(cfg, logs)
                wait_vite_ready(cfg)
                setup["nela_vite"] = True
                # App must open and connect to bridge (user may need window focus once)
                try:
                    bridge.wait_app(timeout=cfg.nela_ready_timeout_sec)
                    setup["nela_bridge_client"] = True
                except Exception as e:
                    setup["nela_bridge_client"] = False
                    setup["nela_bridge_error"] = str(e)
                    setup["ok"] = False
                    layer2 = {
                        "ok": False,
                        "error": (
                            f"Desktop app did not connect to E2E bridge: {e}. "
                            "Ensure the Tauri window launched with NELA_E2E=1."
                        ),
                        "cases": [],
                    }
            if layer2 is None:
                layer2 = run_layer2(
                    cfg,
                    bridge,
                    run_dir / "layer2",
                    ground_truth=gt,
                )
                setup["layer2"] = "ok" if layer2.get("ok") else "fail"
                # Optional Playwright UI mirror (opt-in via NELA_E2E_PLAYWRIGHT=1).
                pw_dir = Path(__file__).resolve().parent.parent / "playwright"
                if (
                    os.environ.get("NELA_E2E_PLAYWRIGHT") == "1"
                    and (pw_dir / "node_modules" / "@playwright" / "test").is_dir()
                ):
                    env = os.environ.copy()
                    env["NELA_E2E_BRIDGE_URL"] = (
                        f"ws://{cfg.e2e_bridge_host}:{cfg.e2e_bridge_port}"
                    )
                    env["NELA_TALLY_E2E_HOST"] = cfg.host
                    env["NELA_TALLY_E2E_PORT"] = str(cfg.port)
                    env["NELA_TALLY_E2E_COMPANY"] = cfg.company
                    pw = subprocess.run(
                        ["npm", "test"],
                        cwd=str(pw_dir),
                        env=env,
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    (run_dir / "layer2" / "playwright_stdout.log").write_text(
                        pw.stdout, encoding="utf-8"
                    )
                    (run_dir / "layer2" / "playwright_stderr.log").write_text(
                        pw.stderr, encoding="utf-8"
                    )
                    setup["playwright"] = "ok" if pw.returncode == 0 else "fail"
                    if pw.returncode != 0 and layer2 is not None:
                        layer2 = dict(layer2)
                        layer2["playwright_ok"] = False
                        # Do not flip overall ok solely on playwright if bridge passed;
                        # still surface in setup for the report.
        else:
            setup["layer2"] = "skipped"
            layer2 = {"ok": True, "cases": [], "passed": 0, "failed": 0, "skipped": 0}

    finally:
        if bridge:
            try:
                bridge.stop()
            except Exception:
                pass
        if nela_proc and not keep_nela:
            nela_proc.stop()
        if tally_proc and kill_tally:
            tally_proc.stop()

    report = build_report(
        cfg,
        run_dir,
        setup=setup,
        layer1=layer1,
        layer2=layer2,
        duration_sec=time.time() - started,
    )
    print(
        json.dumps(
            {
                "ok": report.get("ok"),
                "run_id": run_id,
                "report_md": str(run_dir / "report.md"),
                "report_json": str(run_dir / "report.json"),
                "setup": setup,
                "layer1_failed": (layer1 or {}).get("failed"),
                "layer2_failed": (layer2 or {}).get("failed"),
            },
            indent=2,
        )
    )
    return 0 if report.get("ok") else 1
