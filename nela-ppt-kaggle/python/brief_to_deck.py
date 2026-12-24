"""Turn a NELA presentation brief into compiler DeckSpec JSON.

The brief already lists the slide title, layout, and bullet facts. This module
copies those facts into the compiler's canonical layout names. It does not add
claims, numbers, or assets that the brief does not contain.
"""

from __future__ import annotations

import json
import re

LAYOUTS = {
    "TITLE": "title",
    "SECTION": "section",
    "BULLET": "bullets",
    "BULLETS": "bullets",
    "TWO_COLUMN": "columns",
    "CARDS": "cards",
    "COMPARISON": "comparison",
    "CENTERED": "closing",
    "QUOTE": "quote",
    "STAT": "stat",
    "BLANK": "title",
    # No image asset is available in these briefs, so an image layout would fail strict validation.
    "IMAGE_LEFT": "bullets",
    "IMAGE_RIGHT": "bullets",
    "IMAGE": "bullets",
}
_LAYOUT_TAG = re.compile(r"\s*\((" + "|".join(LAYOUTS) + r")\)")
THEMES = {
    "academic": "academic",
    "corporate": "corporate_light",
    "minimal": "modern_minimal",
    "midnight": "corporate_dark",
    "sunset": "investor_pitch",
    "cyber": "technology",
    "neon": "technology",
    "ocean": "healthcare",
    "forest": "vibrant_gradient",
    "lavender": "creative_studio",
    "rose": "editorial",
    "slate": "financial_report",
}
SLIDE_RE = re.compile(r"^Slide\s+(\d+):\s+(.+?)\s+\(([A-Z0-9_]+)\)\s*$", re.M)


def training_prompt(brief: str) -> str:
    """Prompt the slide plan only, with compiler layout names instead of brief aliases."""
    start = brief.find("Deck\n")
    end = brief.find("Sources the summary")
    body = brief[start:end if end >= 0 else None].strip()
    for alias, canonical in LAYOUTS.items():
        body = body.replace(f"({alias})", f"[{canonical}]")
    return (
        'Return one compact JSON object and nothing else. '
        'schema_version must be "1.0.0". Include title, theme, and slides. '
        'Each slide needs id and layout. Use the bracketed layout name exactly: '
        'title, bullets, columns, cards, comparison, closing, quote, or stat. '
        'bullets and columns use points. '
        'cards and stat use cards with a complete heading; put any remaining words in body. '
        'comparison uses left and right. '
        'closing uses points. Do not repeat the title as message. '
        'Do not copy a layout tag into a title or any other string. '
        'No markdown.\n\n'
        f"{body}\n"
    )


def chat_token_count(tokenizer, messages: list[dict]) -> int:
    """Count tokens in a chat. Do not use len() on the template result; that object is not the id list."""
    encoded = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=False)
    if isinstance(encoded, dict) or hasattr(encoded, "keys"):
        ids = encoded["input_ids"]
    else:
        ids = encoded
    if ids and isinstance(ids[0], (list, tuple)):
        ids = ids[0]
    return len(ids)


def compact_deck(deck: dict) -> str:
    return json.dumps(deck, ensure_ascii=False, separators=(",", ":"))


def brief_to_deck(brief: str) -> dict:
    title = _field(brief, "Title") or "Presentation"
    style = (_field(brief, "Style") or "corporate").strip().lower()
    blocks = _slide_blocks(brief)
    slides = []
    for index, block in enumerate(blocks, start=1):
        slides.append(_slide(index, block))
    if not slides:
        raise ValueError("Brief has no slide-by-slide section")
    return {
        "schema_version": "1.0.0",
        "title": _fit(title, 120),
        "aspect_ratio": "16:9",
        "theme": THEMES.get(style, "corporate_light"),
        "slides": slides,
    }


def _slide(index: int, block: dict) -> dict:
    layout = LAYOUTS.get(block["layout"], "bullets")
    groups = block["groups"]
    points = _points(groups)
    title = _fit(_untag(block["title"]), 120)
    slide: dict = {"id": f"s{index}", "layout": layout, "title": title}
    if len(groups) >= 2 and (layout == "comparison" or block["layout"] == "TWO_COLUMN"):
        slide["layout"] = "comparison"
        slide["left"] = _side(groups[0])
        slide["right"] = _side(groups[1])
    elif layout == "cards" or layout == "stat":
        cards = [_card(point) for point in points[:6]]
        slide["cards"] = cards or [{"heading": _fit(title, 80)}]
    elif layout == "quote":
        slide["message"] = _fit(points[0] if points else title, 700)
    elif layout == "closing":
        if points:
            slide["points"] = points[:8]
        if not points:
            slide["message"] = title
    else:
        if layout == "comparison":
            slide["layout"] = "bullets"
        if points:
            slide["points"] = points[:8]
    return slide


def _side(group: dict) -> dict:
    heading = _fit(_untag(group["heading"] or group["points"][0]), 80)
    points = group["points"][:8]
    return {"heading": heading, "points": points}


def _card(point: str) -> dict:
    """Keep a card phrase whole. A long point keeps its remainder in body instead of ending mid-word."""
    point = _untag(point)
    if len(point) <= 80:
        return {"heading": point}
    heading = _fit(point, 80)
    rest = point[len(heading):].strip()
    card = {"heading": heading}
    if rest:
        card["body"] = _fit(rest, 700)
    return card


def _fit(text: str, limit: int) -> str:
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    window = text[:limit]
    if " " in window:
        return window.rsplit(" ", 1)[0].strip()
    return window.strip()


def _untag(text: str) -> str:
    return " ".join(_LAYOUT_TAG.sub(" ", text).split())


def _points(groups: list[dict]) -> list[str]:
    return [point for group in groups for point in group["points"]]


def _slide_blocks(brief: str) -> list[dict]:
    matches = list(SLIDE_RE.finditer(brief))
    blocks = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(brief)
        body = brief[match.end():end]
        stop = body.find("Sources the summary")
        if stop >= 0:
            body = body[:stop]
        blocks.append({
            "number": int(match.group(1)),
            "title": match.group(2).strip(),
            "layout": match.group(3),
            "groups": _groups(body),
        })
    return blocks


def _groups(body: str) -> list[dict]:
    groups: list[dict] = []
    current = {"heading": "", "points": []}
    for raw in body.splitlines():
        line = raw.strip()
        if not line or line.startswith("Role:"):
            continue
        if line.startswith("- "):
            current["points"].append(_fit(_untag(line[2:].strip()), 700))
            continue
        if current["heading"] or current["points"]:
            groups.append(current)
        current = {"heading": _fit(_untag(line), 120), "points": []}
    if current["heading"] or current["points"]:
        groups.append(current)
    return groups


def _field(brief: str, name: str) -> str:
    match = re.search(rf"^{name}:\s*(.+)$", brief, re.M)
    return match.group(1).strip() if match else ""
