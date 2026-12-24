"""Checks for the compact design plan. The compiler schema is not changed here."""

import json
import subprocess
from pathlib import Path

ROOT_KEYS = {"theme", "density", "slides"}
SLIDE_KEYS = {"layout", "variant", "kicker", "content_ids", "table", "footnote"}
LEGACY_KEYS = {
    "aspect_ratio",
    "deck_summary",
    "schema_version",
    "audience",
    "title",
    "purpose",
    "content",
    "tables",
    "subtitle",
    "points",
    "cards",
    "steps",
    "message",
}
THEMES = {"corporate_light", "academic"}
DENSITIES = {"compact", "balanced"}
LAYOUTS = {"title", "table", "process", "stat"}
TITLE_VARIANTS = {"hero", "editorial"}


def catalog_from_prompt(prompt: str) -> dict:
    marker = "Catalog:\n"
    if marker not in prompt:
        raise ValueError("Prompt has no catalog.")
    return json.loads(prompt.split(marker, 1)[1])


def parse_plan(text: str) -> tuple[dict | None, str | None]:
    body = text.strip()
    if not body:
        return None, "empty"
    try:
        value = json.loads(body)
    except json.JSONDecodeError as exc:
        return None, f"json: {exc.msg} at char {exc.pos}"
    if not isinstance(value, dict):
        return None, "json root is not an object"
    return value, None


def _legacy_keys(value, path, found):
    if isinstance(value, dict):
        for key, item in value.items():
            if key in LEGACY_KEYS:
                found.append(f"{path}{key}")
            _legacy_keys(item, f"{path}{key}.", found)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _legacy_keys(item, f"{path}[{index}].", found)


def schema_errors(plan: dict, catalog: dict) -> list[str]:
    errors = []
    extra = set(plan) - ROOT_KEYS
    missing = ROOT_KEYS - set(plan)
    if extra:
        errors.append(f"root keys {sorted(extra)}")
    if missing:
        errors.append(f"missing root keys {sorted(missing)}")
    legacy = []
    _legacy_keys(plan, "", legacy)
    if legacy:
        errors.append(f"legacy fields {legacy}")
    if plan.get("theme") not in THEMES:
        errors.append(f"theme {plan.get('theme')}")
    if plan.get("density") not in DENSITIES:
        errors.append(f"density {plan.get('density')}")
    slides = plan.get("slides")
    if not isinstance(slides, list) or not slides:
        errors.append("slides must be a non-empty list")
        return errors
    content = catalog.get("content") if isinstance(catalog.get("content"), dict) else {}
    tables = catalog.get("tables") if isinstance(catalog.get("tables"), dict) else {}
    for index, slide in enumerate(slides):
        where = f"slides[{index}]"
        if not isinstance(slide, dict):
            errors.append(f"{where} is not an object")
            continue
        slide_extra = set(slide) - SLIDE_KEYS
        if slide_extra:
            errors.append(f"{where} keys {sorted(slide_extra)}")
        layout = slide.get("layout")
        if layout not in LAYOUTS:
            errors.append(f"{where} layout {layout}")
            continue
        ids = slide.get("content_ids")
        if not isinstance(ids, list) or not ids or not all(isinstance(item, str) for item in ids):
            errors.append(f"{where} content_ids")
            ids = []
        unknown = [item for item in ids if item not in content]
        if unknown:
            errors.append(f"{where} unknown ids {unknown}")
        if layout == "title":
            variant = slide.get("variant")
            if variant is not None and variant not in TITLE_VARIANTS:
                errors.append(f"{where} variant {variant}")
            kicker = slide.get("kicker")
            if kicker is not None and kicker not in content:
                errors.append(f"{where} kicker {kicker}")
            if "table" in slide or "footnote" in slide:
                errors.append(f"{where} title has table fields")
        elif layout == "process":
            if slide.get("variant") != "vertical":
                errors.append(f"{where} process variant")
            if len(ids) < 2:
                errors.append(f"{where} process needs a title id and a step id")
        elif layout == "table":
            if slide.get("table") not in tables:
                errors.append(f"{where} table {slide.get('table')}")
            footnote = slide.get("footnote")
            if footnote is not None and footnote not in content:
                errors.append(f"{where} footnote {footnote}")
            if len(ids) < 1:
                errors.append(f"{where} table needs a title id")
        elif layout == "stat":
            if len(ids) < 2:
                errors.append(f"{where} stat needs a title id and a value id")
            for item in ids[1:]:
                block = content.get(item) or {}
                if not isinstance(block, dict) or not block.get("value"):
                    errors.append(f"{where} {item} has no value")
    return errors


def _heading(content, ident):
    item = content[ident]
    return item.get("heading") or item.get("text")


def _text(content, ident):
    item = content[ident]
    return item.get("text") or item.get("heading")


def resolve_deck(plan: dict, catalog: dict) -> dict:
    content = catalog["content"]
    tables = catalog["tables"]
    slides = []
    for index, spec in enumerate(plan["slides"]):
        ids = spec["content_ids"]
        slide = {"id": f"s{index + 1}", "layout": spec["layout"]}
        if spec.get("variant"):
            slide["variant"] = spec["variant"]
        title_id, rest = ids[0], ids[1:]
        if spec["layout"] == "title":
            slide["title"] = _heading(content, title_id)
            if spec.get("kicker"):
                slide["kicker"] = _heading(content, spec["kicker"])
            if rest:
                slide["subtitle"] = _text(content, rest[0])
        elif spec["layout"] == "stat":
            slide["title"] = _heading(content, title_id)
            cards = []
            for ident in rest:
                item = content[ident]
                cards.append({"heading": item.get("heading"), "value": item.get("value"), "body": item.get("text")})
            slide["cards"] = cards
        elif spec["layout"] == "process":
            slide["title"] = _heading(content, title_id)
            steps = []
            for ident in rest:
                item = content[ident]
                if item.get("heading") and item.get("text"):
                    steps.append({"label": item["heading"], "detail": item["text"]})
                else:
                    steps.append({"label": item.get("text") or item.get("heading")})
            slide["steps"] = steps
        elif spec["layout"] == "table":
            table = tables[spec["table"]]
            slide["title"] = _heading(content, title_id)
            slide["columns"] = table["columns"]
            slide["rows"] = table["rows"]
            if spec.get("footnote"):
                slide["footnote"] = _text(content, spec["footnote"])
        slides.append(slide)
    return {
        "schema_version": "1.0.0",
        "title": _heading(content, "deck_title"),
        "aspect_ratio": "16:9",
        "theme": plan["theme"],
        "style": {"density": plan["density"]},
        "slides": slides,
    }


def compile_deck(deck: dict, cli: Path, work: Path) -> dict:
    work.mkdir(parents=True, exist_ok=True)
    source = work / "deck.json"
    source.write_text(json.dumps(deck), encoding="utf-8")
    completed = subprocess.run(
        ["node", str(cli), "compile", "--input", str(source), "--output", str(work / "deck.pptx"), "--diagnostics", str(work / "diagnostics.json"), "--strict", "true"],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        payload = json.loads(completed.stdout)
    except json.JSONDecodeError:
        payload = {"valid": False, "errors": [{"code": "CLI", "message": (completed.stderr or completed.stdout)[:500]}]}
    payload["returncode"] = completed.returncode
    return payload


def score_text(text: str, prompt: str, target: str, cli: Path | None, work: Path | None) -> dict:
    plan, parse_error = parse_plan(text)
    result = {
        "parse": plan is not None,
        "parse_error": parse_error,
        "schema": False,
        "ids_resolve": False,
        "no_legacy": False,
        "compiler": False,
        "exact": text.strip() == target.strip(),
        "schema_errors": [],
        "compiler_errors": [],
    }
    if plan is None:
        return result
    catalog = catalog_from_prompt(prompt)
    errors = schema_errors(plan, catalog)
    result["schema_errors"] = errors
    result["schema"] = not errors
    result["ids_resolve"] = not any("unknown ids" in error or "kicker" in error or "footnote" in error or "has no value" in error or "table " in error for error in errors)
    result["no_legacy"] = not any(error.startswith("legacy") or error.startswith("root keys") for error in errors)
    if errors or cli is None or work is None:
        return result
    deck = resolve_deck(plan, catalog)
    compiled = compile_deck(deck, cli, work)
    result["compiler"] = bool(compiled.get("valid"))
    result["compiler_errors"] = [item.get("code") for item in compiled.get("errors") or []]
    return result
