"""Contrast and palette measurements. These are heuristics. The VLM judges whether the palette fits the brief."""

from __future__ import annotations

import math
from typing import Any


def _channels(value: str) -> tuple[float, float, float]:
    text = value.strip().lstrip("#")
    if len(text) == 3:
        text = "".join(ch * 2 for ch in text)
    if len(text) != 6:
        return (0.0, 0.0, 0.0)
    return tuple(int(text[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]


def _luminance(value: str) -> float:
    def curve(channel: float) -> float:
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
    red, green, blue = _channels(value)
    return 0.2126 * curve(red) + 0.7152 * curve(green) + 0.0722 * curve(blue)


def contrast_ratio(foreground: str, background: str) -> float:
    left, right = _luminance(foreground), _luminance(background)
    lighter, darker = max(left, right), min(left, right)
    return (lighter + 0.05) / (darker + 0.05)


def _contains(box: dict, point: tuple[float, float]) -> bool:
    return box["x"] <= point[0] <= box["x"] + box["w"] and box["y"] <= point[1] <= box["y"] + box["h"]


def _backdrop(element: dict, elements: list[dict], slide_background: str) -> str:
    center = (element["box"]["x"] + element["box"]["w"] / 2, element["box"]["y"] + element["box"]["h"] / 2)
    behind = [
        other for other in elements
        if other is not element and other.get("z", 0) < element.get("z", 0) and other.get("fill") and _contains(other["box"], center)
    ]
    if not behind:
        return slide_background or "FFFFFF"
    return str(max(behind, key=lambda item: item.get("z", 0))["fill"])


def analyze_ir_color(ir: dict[str, Any]) -> dict[str, Any]:
    ratios: list[float] = []
    low = 0
    title_colors: list[str] = []
    fills: list[str] = []
    for slide in ir.get("slides") or []:
        background = str(slide.get("background") or "FFFFFF")
        elements = list(slide.get("elements") or [])
        for element in elements:
            if element.get("fill"):
                fills.append(str(element["fill"]))
            if element.get("kind") != "text" or not element.get("color"):
                continue
            if element.get("role") == "caption":
                continue
            background_color = _backdrop(element, elements, background)
            ratio = contrast_ratio(str(element["color"]), background_color)
            ratios.append(ratio)
            size = float(element.get("fontSize") or 14)
            minimum = 3.0 if size >= 18 or (element.get("bold") and size >= 14) else 4.5
            if ratio < minimum:
                low += 1
            if size >= 24:
                title_colors.append(str(element["color"]).upper())
    mean_ratio = sum(ratios) / len(ratios) if ratios else 1.0
    contrast_score = max(0.0, min(1.0, (mean_ratio - 1) / 6))
    if low:
        contrast_score = min(contrast_score, max(0.0, 1 - low / max(len(ratios), 1)))
    unique_fills = {color.upper() for color in fills}
    palette_consistency = 1.0 if len(unique_fills) <= 6 else max(0.0, 1 - (len(unique_fills) - 6) / 10)
    title_consistency = 1.0 if len(set(title_colors)) <= 2 else max(0.0, 1 - (len(set(title_colors)) - 2) / 6)
    return {
        "contrast_score": round(contrast_score, 4),
        "mean_contrast_ratio": round(mean_ratio, 3),
        "low_contrast_text_count": low,
        "palette_consistency": round(palette_consistency, 4),
        "title_color_consistency": round(title_consistency, 4),
        "distinct_fills": len(unique_fills),
        "palette_warnings": ["low contrast text"] if low else [],
    }


def analyze_image_palette(image_paths: list[str]) -> dict[str, Any]:
    try:
        from PIL import Image
    except ImportError as exc:
        raise RuntimeError("Pillow is required for rendered-slide color analysis") from exc
    colors: list[tuple[int, int, int]] = []
    for path in image_paths:
        image = Image.open(path).convert("RGB")
        image.thumbnail((160, 90))
        quantized = image.quantize(colors=8, method=Image.Quantize.MEDIANCUT).convert("RGB")
        counts = quantized.getcolors(quantized.size[0] * quantized.size[1]) or []
        colors.extend(rgb for _count, rgb in counts)
    if not colors:
        return {"color_distribution_score": 0.0, "dominant_colors": []}
    unique = list(dict.fromkeys(colors))
    score = 1.0 if len(unique) <= 8 else max(0.0, 1 - (len(unique) - 8) / 16)
    return {
        "color_distribution_score": round(score, 4),
        "dominant_colors": [f"{red:02X}{green:02X}{blue:02X}" for red, green, blue in unique[:8]],
    }


def hue_clash_penalty(hex_colors: list[str]) -> float:
    """Approximate hue crowding. A single accent family is not penalized."""
    hues = []
    for color in hex_colors:
        red, green, blue = _channels(color)
        hue = math.degrees(math.atan2(math.sqrt(3) * (green - blue), 2 * red - green - blue)) % 360
        if max(red, green, blue) - min(red, green, blue) > 0.15:
            hues.append(hue)
    if len(hues) < 3:
        return 0.0
    hues.sort()
    gaps = [hues[index + 1] - hues[index] for index in range(len(hues) - 1)]
    gaps.append(360 - hues[-1] + hues[0])
    occupied = sum(1 for gap in gaps if gap > 28)
    return 0.15 if occupied >= 4 else 0.0
