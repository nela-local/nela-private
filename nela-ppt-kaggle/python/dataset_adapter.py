"""Normalize the local or Kaggle presentation dataset. Does not invent JSON targets."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path

SCHEMA_HINT = """Return one JSON object and nothing else.
A deck must include schema_version "1.0.0", title, theme, and slides.
Each slide needs id and layout. Do not use markdown fences.
Layouts include title, comparison, process, cards, chart, table, closing.
A comparison slide needs left and right, each with a heading or points.
A chart must reference datasets that are included in the same JSON.
"""


@dataclass
class Sample:
    sample_id: str
    slm_input_prompt: str
    prompt: str
    expected_slide_count: int
    task_kind: str
    handoff: dict
    target_json: dict | None
    reference_html: str | None
    split: str
    has_sft_target: bool


def discover_root(explicit: str | None = None) -> Path | None:
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    kaggle = Path("/kaggle/input")
    if kaggle.is_dir():
        candidates.extend(sorted(kaggle.iterdir()))
    here = Path(__file__).resolve()
    candidates.append(here.parents[3] / "nela-sdk" / "python" / "dataset")
    for path in candidates:
        if path.is_dir() and (path / "prompts").is_dir():
            return path
        if path.is_dir():
            for child in path.rglob("prompts"):
                if child.is_dir():
                    return child.parent
    return None


def load_samples(root: str | Path, max_slides: int | None = None, task_kind: str = "deck") -> list[Sample]:
    base = Path(root)
    prompts = sorted((base / "prompts").glob("prompt-*"))
    prompts = [path for path in prompts if path.suffix not in {".error", ".json"} and path.is_file()]
    samples: list[Sample] = []
    for index, path in enumerate(prompts):
        meta_path = base / f"{path.name.removeprefix('prompt-')}.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}
        slide_count = int(meta.get("slide_count") or 1)
        if task_kind == "deck" and max_slides is not None and slide_count > max_slides:
            continue
        html = base / "html" / f"html-{path.name.removeprefix('prompt-')}.html"
        brief = path.read_text(encoding="utf-8").strip()
        target = meta.get("target_json") if isinstance(meta.get("target_json"), dict) else None
        split = "train" if index < int(len(prompts) * 0.8) else "validation" if index < int(len(prompts) * 0.9) else "test"
        prompt = f"{brief}\n\n{SCHEMA_HINT}\nExpected slides: {slide_count if task_kind == 'deck' else 1}\n"
        samples.append(Sample(
            sample_id=path.name,
            slm_input_prompt=brief,
            prompt=prompt,
            expected_slide_count=1 if task_kind == "slide" else slide_count,
            task_kind=task_kind,
            handoff={"brief": brief, "source_meta": {key: meta[key] for key in meta if key != "target_json"}},
            target_json=target,
            reference_html=str(html) if html.is_file() else None,
            split=split,
            has_sft_target=target is not None,
        ))
    return samples


def summarize(samples: list[Sample]) -> dict:
    splits: dict[str, int] = {}
    for sample in samples:
        splits[sample.split] = splits.get(sample.split, 0) + 1
    return {
        "count": len(samples),
        "splits": splits,
        "sft_targets": sum(1 for sample in samples if sample.has_sft_target),
        "html_references": sum(1 for sample in samples if sample.reference_html),
    }


def dump_jsonl(samples: list[Sample], path: str | Path) -> None:
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("w", encoding="utf-8") as handle:
        for sample in samples:
            handle.write(json.dumps(asdict(sample), ensure_ascii=False) + "\n")
