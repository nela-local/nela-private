from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

from .fixtures_synth import generate_fixtures
from .generate import build_company_plan, load_scenario, write_seed
from .push import push_dir
from .record_exports import record_exports
from .verify import verify_out_dir


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="tally_seed",
        description="Generate / push / record Tally XML seed data for NELA",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("generate", help="Write Import XML batches to --out")
    g.add_argument("--scenario", default="msme-trading-gst")
    g.add_argument(
        "--scale",
        default="small",
        help="Scale key from scenario YAML (small|medium|large|insane|…)",
    )
    g.add_argument("--out", type=Path, required=True)
    g.add_argument("--seed", type=int, default=42)
    g.add_argument("--batch-size", type=int, default=100)

    v = sub.add_parser("verify", help="Verify generated Import XML balances")
    v.add_argument("--dir", type=Path, required=True)

    p = sub.add_parser("push", help="POST Import XML to local Tally")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=9000)
    p.add_argument("--company", required=True)
    p.add_argument("--dir", type=Path, required=True)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument(
        "--continue-on-error",
        action="store_true",
        help="Keep pushing later files even if one batch reports exceptions",
    )

    r = sub.add_parser("record-exports", help="Record live Export responses as fixtures")
    r.add_argument("--host", default="127.0.0.1")
    r.add_argument("--port", type=int, default=9000)
    r.add_argument("--company", required=True)
    r.add_argument("--out", type=Path, required=True)
    r.add_argument("--from-date", default="2026-04-01")
    r.add_argument("--to-date", default="2027-03-31")

    f = sub.add_parser(
        "generate-fixtures",
        help="Synthesize Export fixtures without live Tally",
    )
    f.add_argument("--scenario", default="msme-trading-gst")
    f.add_argument("--scale", default="medium")
    f.add_argument("--out", type=Path, required=True)
    f.add_argument("--seed", type=int, default=42)

    args = parser.parse_args(argv)

    if args.cmd == "generate":
        scenario = load_scenario(args.scenario)
        if args.scale not in scenario.get("scales", {}):
            print(
                json.dumps(
                    {
                        "ok": False,
                        "error": f"Unknown scale {args.scale!r}",
                        "available": list(scenario.get("scales", {})),
                    },
                    indent=2,
                )
            )
            return 1
        plan = build_company_plan(scenario, args.scale, seed=args.seed)
        manifest = write_seed(args.out, plan, voucher_batch_size=args.batch_size)
        print(json.dumps({"ok": True, "manifest": manifest}, indent=2))
        return 0

    if args.cmd == "verify":
        result = verify_out_dir(args.dir)
        print(json.dumps(result, indent=2))
        return 0 if result["ok"] else 1

    if args.cmd == "push":
        result = push_dir(
            args.dir,
            args.host,
            args.port,
            args.company,
            dry_run=args.dry_run,
            stop_on_error=not args.continue_on_error,
        )
        # Compact summary for large runs
        summary = {
            "ok": result["ok"],
            "company": result["company"],
            "totals": result.get("totals"),
            "files": len(result.get("results", [])),
            "failed_files": [r["file"] for r in result.get("results", []) if not r.get("ok")],
        }
        print(json.dumps(summary, indent=2))
        # Full detail to sidecar
        detail_path = args.dir / "push_result.json"
        detail_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(f"(full result written to {detail_path})")
        return 0 if result["ok"] else 1

    if args.cmd == "record-exports":
        result = record_exports(
            args.host,
            args.port,
            args.company,
            args.out,
            from_date=date.fromisoformat(args.from_date),
            to_date=date.fromisoformat(args.to_date),
        )
        print(json.dumps(result, indent=2))
        return 0

    if args.cmd == "generate-fixtures":
        meta = generate_fixtures(args.scenario, args.scale, args.out, seed=args.seed)
        print(json.dumps({"ok": True, **meta}, indent=2))
        return 0

    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
