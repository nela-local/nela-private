"""Read compiler geometry diagnostics. These measure fit, not taste."""

from __future__ import annotations

from typing import Any


def geometry_score(diagnostics: dict[str, Any]) -> dict[str, Any]:
    overflow = int(diagnostics.get("text_overflow_count") or 0)
    outside = int(diagnostics.get("out_of_bounds_elements") or 0)
    overlap = int(diagnostics.get("unintended_overlap_count") or 0)
    missing = int(diagnostics.get("missing_assets") or 0)
    raster = int(diagnostics.get("rasterized_slide_count") or 0)
    defects = overflow + outside + overlap + missing + raster
    elements = max(int(diagnostics.get("element_count") or 1), 1)
    score = max(0.0, 1 - defects / elements)
    return {
        "geometry_score": round(score, 4),
        "text_overflow_count": overflow,
        "out_of_bounds_elements": outside,
        "unintended_overlap_count": overlap,
        "missing_assets": missing,
        "rasterized_slide_count": raster,
    }
