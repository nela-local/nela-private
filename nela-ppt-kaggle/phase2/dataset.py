"""Load the Phase I split. Held-out rows are never returned as training rows."""

from __future__ import annotations

import json
from pathlib import Path

from brief_to_deck import training_prompt
from dataset_adapter import Sample, load_samples


def load_phase2_rows(dataset_root: str | Path | None = None, jsonl_dir: str | Path | None = None) -> tuple[list[Sample], list[Sample]]:
    if jsonl_dir:
        base = Path(jsonl_dir)
        train = _read_jsonl(base / "train.jsonl")
        heldout = _read_jsonl(base / "heldout.jsonl")
        if not train or not heldout:
            raise FileNotFoundError(f"Expected train.jsonl and heldout.jsonl in {base}")
        return train, heldout
    if dataset_root is None:
        raise ValueError("Provide dataset_root or jsonl_dir")
    samples = load_samples(dataset_root, task_kind="deck")
    prepared: list[Sample] = []
    for sample in samples:
        sample.prompt = training_prompt(sample.slm_input_prompt)
        prepared.append(sample)
    train = [sample for sample in prepared if sample.split == "train"]
    heldout = [sample for sample in prepared if sample.split != "train"]
    return train, heldout


def _read_jsonl(path: Path) -> list[Sample]:
    if not path.is_file():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        raw = json.loads(line)
        rows.append(Sample(
            sample_id=str(raw["sample_id"]),
            slm_input_prompt=str(raw.get("slm_input_prompt") or ""),
            prompt=str(raw["prompt"]),
            expected_slide_count=int(raw.get("expected_slide_count") or 1),
            task_kind=str(raw.get("task_kind") or "deck"),
            handoff=raw.get("handoff") if isinstance(raw.get("handoff"), dict) else {},
            target_json=raw.get("target_json") if isinstance(raw.get("target_json"), dict) else None,
            reference_html=raw.get("reference_html"),
            split=str(raw.get("split") or "train"),
            has_sft_target=bool(raw.get("has_sft_target")),
        ))
    return rows
