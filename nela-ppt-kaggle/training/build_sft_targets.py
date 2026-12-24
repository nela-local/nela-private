"""Build supervised JSON targets from presentation briefs and keep only compiler-valid decks."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from brief_to_deck import brief_to_deck  # noqa: E402
from dataset_adapter import discover_root, dump_jsonl, load_samples  # noqa: E402
from nela_validator import NelaPresentationValidator  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--compiler", default=str(ROOT.parent / "presentation-compiler"))
    parser.add_argument("--dataset", default=None)
    parser.add_argument("--output", default=str(ROOT / "output" / "sft"))
    args = parser.parse_args()
    root = discover_root(args.dataset)
    if root is None:
        print("No presentation dataset was found.", file=sys.stderr)
        return 2
    samples = load_samples(root, task_kind="deck")
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    accepted = []
    rejected = []
    with NelaPresentationValidator(args.compiler) as validator:
        for sample in samples:
            try:
                deck = brief_to_deck(sample.slm_input_prompt)
            except ValueError as exc:
                rejected.append({"sample_id": sample.sample_id, "reason": str(exc)})
                continue
            text = json.dumps(deck, ensure_ascii=False)
            result = validator.validate(text, expected_slide_count=sample.expected_slide_count, kind="deck")
            if not result.valid:
                rejected.append({
                    "sample_id": sample.sample_id,
                    "reason": [item.get("code") for item in result.errors[:6]],
                })
                continue
            sample.target_json = deck
            sample.has_sft_target = True
            accepted.append(sample)
    train = [sample for sample in accepted if sample.split == "train"]
    heldout = [sample for sample in accepted if sample.split != "train"]
    dump_jsonl(train, output / "train.jsonl")
    dump_jsonl(heldout, output / "heldout.jsonl")
    (output / "rejected.json").write_text(json.dumps(rejected, indent=2), encoding="utf-8")
    summary = {
        "dataset": str(root),
        "briefs": len(samples),
        "sft_targets": len(accepted),
        "rejected": len(rejected),
        "train": len(train),
        "heldout": len(heldout),
        "note": "Targets are the brief's own slide facts in DeckSpec form. HTML was not converted.",
    }
    (output / "sft_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0 if accepted else 3


if __name__ == "__main__":
    raise SystemExit(main())
