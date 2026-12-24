from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

from .config_loader import E2EConfig


# Surfaces Layer 1 must cover (implemented Export APIs).
LAYER1_SURFACES = [
    "scan_ports",
    "connect",
    "ping",
    "status",
    "list_ledgers",
    "list_groups",
    "trial_balance",
    "daybook",
    "bills",
    "outstanding",
    "sales",
    "cash_bank",
    "disconnect",
]


def run_layer1(cfg: E2EConfig, out_dir: Path, seed_dir: Path | None) -> dict[str, Any]:
    """
    Run Rust live-tally-e2e tests against the running Tally instance.
    Results are written as JSON by the test binary into out_dir.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    results_path = out_dir / "layer1_results.json"
    env = os.environ.copy()
    env["NELA_TALLY_E2E"] = "1"
    env["NELA_TALLY_E2E_HOST"] = cfg.host
    env["NELA_TALLY_E2E_PORT"] = str(cfg.port)
    env["NELA_TALLY_E2E_COMPANY"] = cfg.company
    env["NELA_TALLY_E2E_OUT"] = str(out_dir)
    if seed_dir:
        env["NELA_TALLY_E2E_SEED_DIR"] = str(seed_dir)
    env["NELA_TALLY_E2E_TOLERANCE"] = str(cfg.amount_tolerance)

    cmd = [
        "cargo",
        "test",
        "-p",
        "app",
        "--features",
        "live-tally-e2e",
        "--lib",
        "connectors::tally::live_e2e",
        "--",
        "--ignored",
        "--nocapture",
        "--test-threads=1",
    ]
    proc = subprocess.run(
        cmd,
        cwd=str(cfg.nela_cwd / "src-tauri"),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    (out_dir / "cargo_stdout.log").write_text(proc.stdout, encoding="utf-8")
    (out_dir / "cargo_stderr.log").write_text(proc.stderr, encoding="utf-8")

    cases: list[dict[str, Any]] = []
    ground_truth: dict[str, Any] = {}
    if results_path.is_file():
        try:
            payload = json.loads(results_path.read_text(encoding="utf-8"))
            cases = payload.get("cases") or []
            if isinstance(payload.get("ground_truth"), dict):
                ground_truth = dict(payload["ground_truth"])
        except json.JSONDecodeError as e:
            cases = [
                {
                    "id": "layer1_results_parse",
                    "status": "fail",
                    "error": f"Could not parse layer1_results.json: {e}",
                }
            ]
    else:
        # Fallback: mark all surfaces based on cargo exit
        status = "pass" if proc.returncode == 0 else "fail"
        for surf in LAYER1_SURFACES:
            cases.append(
                {
                    "id": surf,
                    "surface": surf,
                    "status": status,
                    "error": None
                    if proc.returncode == 0
                    else "No layer1_results.json; see cargo logs",
                }
            )

    passed = sum(1 for c in cases if c.get("status") == "pass")
    failed = sum(1 for c in cases if c.get("status") == "fail")
    skipped = sum(1 for c in cases if c.get("status") == "skipped")
    return {
        "ok": proc.returncode == 0 and failed == 0,
        "returncode": proc.returncode,
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "cases": cases,
        "ground_truth": ground_truth,
        "results_path": str(results_path),
    }
