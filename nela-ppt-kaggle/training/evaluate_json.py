"""Score raw completions. This does not repair JSON and does not generate a PPTX."""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from nela_validator import NelaPresentationValidator  # noqa: E402
from rewards import NelaJsonReward, completion_text  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--compiler", default=str(ROOT.parent / "presentation-compiler"))
    parser.add_argument("--generations", required=True, help="JSONL with completion, expected_slide_count, task_kind")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    rows = [json.loads(line) for line in Path(args.generations).read_text(encoding="utf-8").splitlines() if line.strip()]
    with NelaPresentationValidator(args.compiler) as validator:
        reward = NelaJsonReward(validator)
        results = validator.validate_batch(
            [completion_text(row.get("completion", "")) for row in rows],
            expected_slide_count=[row.get("expected_slide_count") for row in rows],
            kind=[row.get("task_kind", "auto") for row in rows],
        )
        scores = reward.score_batch(
            [row.get("completion", "") for row in rows],
            metadata=[{"expected_slide_count": row.get("expected_slide_count", 1), "task_kind": row.get("task_kind", "auto")} for row in rows],
        )
    n = len(results)
    report = {
        "n": n,
        "strict_json_parse_rate": _rate(sum(item.json_parse_valid for item in results), n),
        "schema_valid_rate": _rate(sum(item.schema_valid for item in results), n),
        "semantic_valid_rate": _rate(sum(item.semantic_valid for item in results), n),
        "complete_rate": _rate(sum(item.complete for item in results), n),
        "renderer_compatible_rate": _rate(sum(item.renderer_compatible for item in results), n),
        "mean_reward": statistics.fmean(item.total for item in scores) if scores else 0,
        "mean_validation_ms": statistics.fmean(item.validation_time_ms for item in results) if results else 0,
        "note": "A small sample cannot establish a 99% validity rate. Numerator and denominator are both reported.",
    }
    Path(args.output).write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


def _rate(numerator: int, denominator: int) -> dict[str, float | int]:
    return {"numerator": numerator, "denominator": denominator, "rate": (numerator / denominator) if denominator else 0}


if __name__ == "__main__":
    raise SystemExit(main())
