"""Font-size and hierarchy checks from compiler IR. A small title is a defect. A quiet deck is not."""

from __future__ import annotations

from typing import Any


def typography_score(ir: dict[str, Any], diagnostics: dict[str, Any]) -> dict[str, Any]:
    sizes = [float(element["fontSize"]) for slide in ir.get("slides") or [] for element in slide.get("elements") or [] if element.get("fontSize")]
    minimum = min(sizes) if sizes else diagnostics.get("min_font_size")
    headings = [float(element["fontSize"]) for slide in ir.get("slides") or [] for element in slide.get("elements") or [] if element.get("fontSize") and float(element["fontSize"]) >= 24]
    body = [size for size in sizes if size < 24]
    tiny = sum(1 for size in body if size < 12)
    hierarchy = 1.0
    if headings and body and max(body) >= min(headings):
        hierarchy = 0.4
    elif not headings and len(sizes) > 3:
        hierarchy = 0.7
    size_score = 1.0 if minimum is None or float(minimum) >= 14 else max(0.0, float(minimum) / 14)
    if tiny:
        size_score = min(size_score, 0.35)
    return {
        "typography_score": round(0.6 * size_score + 0.4 * hierarchy, 4),
        "min_font_size": minimum,
        "tiny_body_text_count": tiny,
    }
