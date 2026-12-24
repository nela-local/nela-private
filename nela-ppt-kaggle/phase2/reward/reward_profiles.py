"""One brief selects one profile. All four GRPO drafts of that brief share it."""

from __future__ import annotations

PROFILES: dict[str, dict[str, float]] = {
    "academic": {"factual_fidelity": 0.30, "readability": 0.22, "layout_suitability": 0.18, "information_hierarchy": 0.18, "narrative_flow": 0.12},
    "investor": {"information_hierarchy": 0.24, "narrative_flow": 0.20, "factual_fidelity": 0.20, "communication_effectiveness": 0.20, "professional_polish": 0.16},
    "financial": {"factual_fidelity": 0.34, "readability": 0.22, "chart_diagram_quality": 0.18, "design_consistency": 0.14, "information_hierarchy": 0.12},
    "marketing": {"color_harmony": 0.22, "visual_balance": 0.18, "professional_polish": 0.18, "communication_effectiveness": 0.22, "prompt_adherence": 0.20},
    "technical": {"layout_suitability": 0.24, "chart_diagram_quality": 0.22, "factual_fidelity": 0.20, "readability": 0.18, "design_consistency": 0.16},
    "general": {"prompt_adherence": 0.16, "factual_fidelity": 0.16, "layout_suitability": 0.14, "information_hierarchy": 0.14, "visual_balance": 0.12, "readability": 0.14, "design_consistency": 0.14},
}

SEMANTIC_KEYS = ("prompt_adherence", "content_relevance", "factual_fidelity", "narrative_flow", "communication_effectiveness")
VISUAL_KEYS = (
    "layout_suitability", "information_hierarchy", "visual_balance", "color_harmony", "color_consistency",
    "typography", "readability", "chart_diagram_quality", "design_consistency", "professional_polish",
)


def select_profile(brief: str) -> str:
    text = brief.lower()
    checks = (
        ("investor", ("investor", "pitch", "fundrais")),
        ("financial", ("revenue", "financial", "budget", "quarter")),
        ("marketing", ("marketing", "brand", "campaign")),
        ("technical", ("architecture", "system design", "api ")),
        ("academic", ("academic", "lecture", "student", "research")),
    )
    for name, needles in checks:
        if any(needle in text for needle in needles):
            return name
    return "general"


def profile_weights(name: str) -> dict[str, float]:
    weights = PROFILES[name]
    total = sum(weights.values())
    return {key: value / total for key, value in weights.items()}
