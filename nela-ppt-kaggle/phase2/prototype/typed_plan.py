"""Typed design-plan contract.

The compiler schema is unchanged. A plan only chooses theme, density, layout, and
ids. Sentences stay in the catalog and are copied from the brief. Suggested layout
names from the brief are used to type entries and to build one target. They are not
written into the model prompt.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT_KEYS = {"theme", "density", "slides"}
SLIDE_KEYS = {"layout", "variant", "kicker", "content_ids", "left_ids", "right_ids"}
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
    "table",
    "footnote",
}
THEMES = {"corporate_light", "academic", "modern_minimal"}
DENSITIES = {"compact", "balanced", "spacious"}
LAYOUTS = {"title", "section", "process", "cards", "stat", "quote", "comparison"}
TITLE_VARIANTS = {"hero", "editorial"}
BODY_TYPES = {"point", "card", "stat", "quote"}
STYLE = {
    "academic": ("academic", "balanced", "editorial"),
    "corporate": ("corporate_light", "compact", "hero"),
    "minimal": ("modern_minimal", "spacious", "editorial"),
}
SLIDE_RE = re.compile(r"^Slide (\d+): (.+) \(([A-Z_]+)\)$")
NUMBER_RE = re.compile(
    r"(?<![\w.])(?:\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|\$?\d+(?:\.\d+)?%?|\d+(?:\.\d+)?\s?(?:TB|GB|MB|k))(?![\w.])",
    re.IGNORECASE,
)


def parse_brief(text: str) -> dict:
    summary = _section(text, "Overall summary", "How the deck should unfold")
    title = _field(text, "Title")
    audience = _field(text, "Audience")
    purpose = _field(text, "Purpose")
    style = _field(text, "Style")
    body = text.split("Slide-by-slide summary", 1)[1]
    body = body.split("Sources the summary is based on", 1)[0]
    slides = []
    current = None
    group = None
    for raw in body.splitlines():
        line = raw.strip()
        match = SLIDE_RE.match(line)
        if match:
            current = {"number": int(match.group(1)), "title": match.group(2).strip(), "kind": match.group(3), "groups": []}
            slides.append(current)
            group = None
            continue
        if current is None or not line or line.startswith("Role:"):
            continue
        if line.startswith("- "):
            if group is None:
                group = {"heading": current["title"], "points": []}
                current["groups"].append(group)
            group["points"].append(line[2:].strip())
            continue
        group = {"heading": line, "points": []}
        current["groups"].append(group)
    if not slides or not title or not summary:
        raise ValueError("Brief is missing a title, summary, or slide list")
    return {
        "title": title,
        "summary": summary.strip(),
        "audience": audience,
        "purpose": purpose,
        "style": style,
        "slides": slides,
    }


def catalog_from_brief(text: str) -> dict:
    brief = parse_brief(text)
    items = [
        {"id": "deck_title", "type": "title", "text": brief["title"]},
        {"id": "summary", "type": "summary", "text": brief["summary"]},
        {"id": "audience", "type": "label", "text": brief["audience"]},
    ]
    groups = []
    for slide in brief["slides"]:
        slide_groups = []
        for group_index, group in enumerate(slide["groups"], start=1):
            heading_id = f"s{slide['number']}_h{group_index}"
            items.append({"id": heading_id, "type": "heading", "text": group["heading"]})
            point_ids = []
            for point_index, point in enumerate(group["points"], start=1):
                kind = _point_type(slide["kind"], point)
                item = {"id": f"s{slide['number']}_g{group_index}_p{point_index}", "type": kind, "text": point}
                if kind == "stat":
                    item["value"] = _stat_value(point)
                items.append(item)
                point_ids.append(item["id"])
            slide_groups.append({"heading_id": heading_id, "point_ids": point_ids, "kind": slide["kind"]})
        groups.append({
            "number": slide["number"],
            "title": slide["title"],
            "kind": slide["kind"],
            "groups": slide_groups,
        })
    _require_verbatim(text, items)
    return {
        "audience": brief["audience"],
        "purpose": brief["purpose"],
        "style": brief["style"],
        "items": items,
        "groups": groups,
    }


def render_prompt(catalog: dict) -> str:
    items = {item["id"]: item for item in catalog["items"]}
    public = []
    for item in catalog["items"]:
        entry = {"id": item["id"], "type": item["type"], "text": item["text"]}
        if item["type"] == "stat":
            entry["value"] = item["value"]
        public.append(entry)
    allowed = _allowed_layouts(items, catalog["groups"])
    return (
        "Choose a slide plan. Reply with one JSON object and no other text.\n"
        "Use only ids from the catalog. Do not write the sentences yourself.\n"
        "The object has theme, density, and slides.\n"
        "theme is corporate_light, academic, or modern_minimal.\n"
        "density is compact, balanced, or spacious.\n"
        "Each slide has a layout. Use content_ids unless the layout is comparison.\n"
        f"Allowed layouts for this catalog: {', '.join(allowed)}.\n"
        "A title slide uses the title id, may use the summary id, and may set kicker to the label id.\n"
        "variant on a title slide is hero or editorial.\n"
        "A section slide uses one heading id.\n"
        "A process slide sets variant to vertical, uses one heading id, then point ids.\n"
        "A cards slide uses one heading id, then card ids.\n"
        "A stat slide uses one heading id, then stat ids.\n"
        "A quote slide uses one heading id, then one quote id.\n"
        "A comparison slide uses one heading id in content_ids. left_ids and right_ids each start with a heading id and continue with point ids.\n"
        "Do not use a table, a hub, or a diagram.\n\n"
        f"Purpose: {catalog['purpose']}\n"
        f"Audience: {catalog['audience']}\n"
        f"Requested style: {catalog['style']}\n"
        f"Catalog:\n{json.dumps(public, ensure_ascii=False, separators=(',', ':'))}"
    )


def gold_plan(catalog: dict) -> dict:
    items = {item["id"]: item for item in catalog["items"]}
    theme, density, variant = STYLE[catalog["style"]]
    slides = [{
        "layout": "title",
        "variant": variant,
        "kicker": "audience",
        "content_ids": ["deck_title", "summary"],
    }]
    for slide in catalog["groups"]:
        slides.extend(_gold_slides(slide, items))
    return {"theme": theme, "density": density, "slides": slides}


def score_plan(plan: dict, catalog: dict) -> dict:
    items = {item["id"]: item for item in catalog["items"]}
    result = {
        "parse": True,
        "schema": False,
        "ids_exist": False,
        "type_ok": False,
        "coverage": 0.0,
        "schema_errors": [],
        "type_errors": [],
        "missing_ids": [],
    }
    errors = _schema_errors(plan, items, catalog["groups"])
    result["schema_errors"] = errors
    result["schema"] = not errors
    missing = _missing_ids(plan, items)
    result["missing_ids"] = missing
    result["ids_exist"] = not missing and result["schema"]
    type_errors = _type_errors(plan, items) if result["ids_exist"] else ["unchecked"]
    result["type_errors"] = type_errors
    result["type_ok"] = result["ids_exist"] and not type_errors
    result["coverage"] = _coverage(plan, items)
    return result


def resolve_deck(plan: dict, catalog: dict) -> dict:
    items = {item["id"]: item for item in catalog["items"]}
    slides = []
    for index, spec in enumerate(plan["slides"], start=1):
        layout = spec["layout"]
        slide = {"id": f"s{index}", "layout": layout}
        if layout == "title":
            ids = spec["content_ids"]
            slide["title"] = items[ids[0]]["text"]
            if spec.get("kicker"):
                slide["kicker"] = items[spec["kicker"]]["text"]
            if spec.get("variant"):
                slide["variant"] = spec["variant"]
            if len(ids) > 1:
                slide["subtitle"] = items[ids[1]]["text"]
        elif layout == "section":
            slide["title"] = items[spec["content_ids"][0]]["text"]
        elif layout == "process":
            ids = spec["content_ids"]
            slide["title"] = items[ids[0]]["text"]
            slide["variant"] = "vertical"
            slide["steps"] = [{"label": items[item]["text"]} for item in ids[1:]]
        elif layout in {"cards", "stat"}:
            ids = spec["content_ids"]
            slide["title"] = items[ids[0]]["text"]
            cards = []
            for item_id in ids[1:]:
                item = items[item_id]
                card = {"body": item["text"]}
                if item.get("value"):
                    card["value"] = item["value"]
                cards.append(card)
            slide["cards"] = cards
        elif layout == "quote":
            ids = spec["content_ids"]
            slide["title"] = items[ids[0]]["text"]
            slide["message"] = items[ids[1]]["text"]
        elif layout == "comparison":
            slide["title"] = items[spec["content_ids"][0]]["text"]
            slide["left"] = _side(items, spec["left_ids"])
            slide["right"] = _side(items, spec["right_ids"])
        slides.append(slide)
    return {
        "schema_version": "1.0.0",
        "title": items["deck_title"]["text"],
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


def _gold_slides(slide: dict, items: dict) -> list[dict]:
    populated = [group for group in slide["groups"] if group["point_ids"]]
    kind = slide["kind"]
    if kind == "SECTION" or not populated:
        heading = slide["groups"][0]["heading_id"] if slide["groups"] else None
        slides = [{"layout": "section", "content_ids": [heading]}] if heading else []
        for group in populated:
            slides.extend(_chunk_process(group["heading_id"], group["point_ids"]))
        return slides
    if kind == "CARDS":
        slides = []
        for group in populated:
            slides.extend(_chunk_ids("cards", group["heading_id"], group["point_ids"], 4))
        return slides
    if kind == "STAT":
        slides = []
        for group in populated:
            stats = [item for item in group["point_ids"] if items[item]["type"] == "stat"]
            points = [item for item in group["point_ids"] if items[item]["type"] != "stat"]
            if stats:
                slides.extend(_chunk_ids("stat", group["heading_id"], stats, 3))
            if points:
                slides.extend(_chunk_process(group["heading_id"], points))
        return slides
    if kind == "QUOTE":
        slides = []
        for group in populated:
            for point_id in group["point_ids"]:
                slides.append({"layout": "quote", "content_ids": [group["heading_id"], point_id]})
        return slides
    if kind in {"TWO_COLUMN", "COMPARISON"} and len(populated) >= 2:
        left, right = populated[0], populated[1]
        slides = [{
            "layout": "comparison",
            "content_ids": [left["heading_id"]],
            "left_ids": [left["heading_id"], *left["point_ids"][:6]],
            "right_ids": [right["heading_id"], *right["point_ids"][:6]],
        }]
        if len(left["point_ids"]) > 6:
            slides.extend(_chunk_process(left["heading_id"], left["point_ids"][6:]))
        if len(right["point_ids"]) > 6:
            slides.extend(_chunk_process(right["heading_id"], right["point_ids"][6:]))
        for group in populated[2:]:
            slides.extend(_chunk_process(group["heading_id"], group["point_ids"]))
        return slides
    slides = []
    for group in populated:
        slides.extend(_chunk_process(group["heading_id"], group["point_ids"]))
    return slides


def _chunk_process(heading_id: str, point_ids: list[str]) -> list[dict]:
    return _chunk_ids("process", heading_id, point_ids, 5)


def _chunk_ids(layout: str, heading_id: str, point_ids: list[str], size: int) -> list[dict]:
    slides = []
    for start in range(0, len(point_ids), size):
        slide = {"layout": layout, "content_ids": [heading_id, *point_ids[start:start + size]]}
        if layout == "process":
            slide["variant"] = "vertical"
        slides.append(slide)
    return slides


def _point_type(kind: str, point: str) -> str:
    if kind == "CARDS":
        return "card"
    if kind == "QUOTE":
        return "quote"
    if kind == "STAT" and _stat_value(point):
        return "stat"
    return "point"


def _stat_value(text: str) -> str | None:
    matches = [match.group(0).strip() for match in NUMBER_RE.finditer(text)]
    if not matches:
        return None
    preferred = [match for match in matches if re.search(r"%|TB|GB|MB|\$|k", match, re.IGNORECASE)]
    return preferred[0] if preferred else matches[0]


def _allowed_layouts(items: dict, groups: list[dict]) -> list[str]:
    types = {item["type"] for item in items.values()}
    allowed = ["title"]
    if "heading" in types:
        allowed.append("section")
    if "heading" in types and "point" in types:
        allowed.append("process")
    if "heading" in types and "card" in types:
        allowed.append("cards")
    if "heading" in types and "stat" in types:
        allowed.append("stat")
    if "heading" in types and "quote" in types:
        allowed.append("quote")
    paired = any(len([group for group in slide["groups"] if group["point_ids"]]) >= 2 for slide in groups)
    if paired and "point" in types:
        allowed.append("comparison")
    return [layout for layout in ("title", "section", "process", "cards", "stat", "quote", "comparison") if layout in allowed]


def score_text(text: str, prompt: str, cli: Path | None = None, work: Path | None = None) -> dict:
    plan, parse_error = _parse_plan(text)
    items = {item["id"]: item for item in json.loads(prompt.split("Catalog:\n", 1)[1])}
    allowed = _allowed_from_prompt(prompt)
    result = {
        "parse": plan is not None,
        "parse_error": parse_error,
        "schema": False,
        "ids_exist": False,
        "type_ok": False,
        "coverage": 0.0,
        "compiler": False,
        "schema_errors": [],
        "type_errors": [],
        "missing_ids": [],
        "compiler_errors": [],
    }
    if plan is None:
        return result
    errors = _schema_errors(plan, items, allowed=allowed)
    result["schema_errors"] = errors
    result["schema"] = not errors
    missing = _missing_ids(plan, items)
    result["missing_ids"] = missing
    result["ids_exist"] = not missing and result["schema"]
    type_errors = _type_errors(plan, items) if result["ids_exist"] else ["unchecked"]
    result["type_errors"] = type_errors
    result["type_ok"] = result["ids_exist"] and not type_errors
    result["coverage"] = _coverage(plan, items)
    if not result["type_ok"] or cli is None or work is None:
        return result
    compiled = compile_deck(resolve_deck(plan, {"items": list(items.values())}), cli, work)
    result["compiler"] = bool(compiled.get("valid"))
    result["compiler_errors"] = [item.get("code") for item in compiled.get("errors") or []]
    return result


def _parse_plan(text: str) -> tuple[dict | None, str | None]:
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


def _allowed_from_prompt(prompt: str) -> set[str]:
    line = next(line for line in prompt.splitlines() if line.startswith("Allowed layouts"))
    listed = line.split(":", 1)[1].strip().rstrip(".").split(", ")
    return set(listed)


def _schema_errors(plan: dict, items: dict, groups: list[dict] | None = None, allowed: set[str] | None = None) -> list[str]:
    errors = []
    if allowed is None:
        allowed = set(_allowed_layouts(items, groups or []))
    if not isinstance(plan, dict):
        return ["plan is not an object"]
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
    for index, slide in enumerate(slides):
        where = f"slides[{index}]"
        if not isinstance(slide, dict):
            errors.append(f"{where} is not an object")
            continue
        slide_extra = set(slide) - SLIDE_KEYS
        if slide_extra:
            errors.append(f"{where} keys {sorted(slide_extra)}")
        layout = slide.get("layout")
        if layout not in LAYOUTS or layout not in allowed:
            errors.append(f"{where} layout {layout}")
            continue
        ids = slide.get("content_ids")
        if layout != "comparison" and (not isinstance(ids, list) or not ids or not all(isinstance(item, str) for item in ids)):
            errors.append(f"{where} content_ids")
            continue
        if layout == "title":
            variant = slide.get("variant")
            if variant is not None and variant not in TITLE_VARIANTS:
                errors.append(f"{where} variant {variant}")
            if "left_ids" in slide or "right_ids" in slide:
                errors.append(f"{where} title has comparison fields")
        elif layout == "process":
            if slide.get("variant") != "vertical":
                errors.append(f"{where} process variant")
            if not isinstance(ids, list) or len(ids) < 2:
                errors.append(f"{where} process needs a heading and a point")
        elif layout in {"cards", "stat"} and (not isinstance(ids, list) or len(ids) < 2):
            errors.append(f"{where} {layout} needs a heading and a body id")
        elif layout == "quote" and (not isinstance(ids, list) or len(ids) != 2):
            errors.append(f"{where} quote needs a heading and a quote")
        elif layout == "section" and (not isinstance(ids, list) or len(ids) != 1):
            errors.append(f"{where} section needs one heading")
        elif layout == "comparison":
            left, right = slide.get("left_ids"), slide.get("right_ids")
            if not isinstance(ids, list) or len(ids) != 1:
                errors.append(f"{where} comparison title")
            if not isinstance(left, list) or len(left) < 2 or not isinstance(right, list) or len(right) < 2:
                errors.append(f"{where} comparison sides")
    return errors


def _slide_list(plan: dict) -> list:
    slides = plan.get("slides") if isinstance(plan, dict) else None
    return slides if isinstance(slides, list) else []


def _missing_ids(plan: dict, items: dict) -> list[str]:
    missing = []
    for slide in _slide_list(plan):
        if not isinstance(slide, dict):
            continue
        for key in ("content_ids", "left_ids", "right_ids", "kicker"):
            value = slide.get(key)
            values = [value] if isinstance(value, str) else value if isinstance(value, list) else []
            missing.extend(item for item in values if item not in items)
    return missing


def _type_errors(plan: dict, items: dict) -> list[str]:
    errors = []
    for index, slide in enumerate(plan["slides"]):
        where = f"slides[{index}]"
        layout = slide["layout"]
        ids = slide.get("content_ids") or []
        if layout == "title":
            if items[ids[0]]["type"] != "title":
                errors.append(f"{where} title id")
            if len(ids) > 1 and items[ids[1]]["type"] != "summary":
                errors.append(f"{where} summary id")
            kicker = slide.get("kicker")
            if kicker is not None and items[kicker]["type"] != "label":
                errors.append(f"{where} kicker")
        elif layout in {"section", "process", "cards", "stat", "quote"}:
            if items[ids[0]]["type"] != "heading":
                errors.append(f"{where} heading")
            expected = {"process": "point", "cards": "card", "stat": "stat", "quote": "quote"}.get(layout)
            if expected:
                for item in ids[1:]:
                    if items[item]["type"] != expected:
                        errors.append(f"{where} {item} is {items[item]['type']}")
        elif layout == "comparison":
            if items[ids[0]]["type"] != "heading":
                errors.append(f"{where} title")
            for side_name in ("left_ids", "right_ids"):
                side = slide[side_name]
                if items[side[0]]["type"] != "heading":
                    errors.append(f"{where} {side_name} heading")
                for item in side[1:]:
                    if items[item]["type"] != "point":
                        errors.append(f"{where} {item} is {items[item]['type']}")
    return errors


def _coverage(plan: dict, items: dict) -> float:
    required = [item["id"] for item in items.values() if item["type"] in BODY_TYPES]
    if not required:
        return 1.0
    used = set()
    for slide in _slide_list(plan):
        if not isinstance(slide, dict):
            continue
        for key in ("content_ids", "left_ids", "right_ids"):
            for item in slide.get(key) or []:
                used.add(item)
    return len([item for item in required if item in used]) / len(required)


def _legacy_keys(value, path, found):
    if isinstance(value, dict):
        for key, item in value.items():
            if key in LEGACY_KEYS:
                found.append(f"{path}{key}")
            _legacy_keys(item, f"{path}{key}.", found)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _legacy_keys(item, f"{path}[{index}].", found)


def _side(items: dict, ids: list[str]) -> dict:
    return {"heading": items[ids[0]]["text"], "points": [items[item]["text"] for item in ids[1:]]}


def _section(text: str, start: str, end: str) -> str:
    chunk = text.split(start, 1)[1].split(end, 1)[0]
    return " ".join(line.strip() for line in chunk.splitlines() if line.strip())


def _field(text: str, name: str) -> str:
    match = re.search(rf"^{name}: (.+)$", text, re.MULTILINE)
    if not match:
        raise ValueError(f"Brief is missing {name}")
    return match.group(1).strip()


def _require_verbatim(brief: str, items: list[dict]) -> None:
    for item in items:
        if item["text"] not in brief:
            raise ValueError(f"{item['id']} is not verbatim")
        if item.get("value") and item["value"] not in item["text"]:
            raise ValueError(f"{item['id']} value is not in its text")
