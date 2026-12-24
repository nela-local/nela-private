"""Context-aware reward. Valid JSON is a gate. It is not a perfect score."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from phase2.config import RewardWeights
from phase2.reward.reward_profiles import SEMANTIC_KEYS, VISUAL_KEYS, profile_weights, select_profile


@dataclass
class RewardRecord:
    total: float
    profile: str
    deterministic: float | None
    semantic: float | None
    visual: float | None
    penalty: float
    skipped_judge: bool
    reason: str
    details: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "total": self.total,
            "profile": self.profile,
            "deterministic": self.deterministic,
            "semantic": self.semantic,
            "visual": self.visual,
            "penalty": self.penalty,
            "skipped_judge": self.skipped_judge,
            "reason": self.reason,
            "details": self.details,
        }


def _mean(scores: dict[str, float | None], keys: tuple[str, ...], weights: dict[str, float]) -> float | None:
    weighted = [
        (weights[key], float(scores[key]))
        for key in keys
        if key in weights and scores.get(key) is not None
    ]
    if weighted:
        weight_sum = sum(weight for weight, _value in weighted)
        return sum(weight * value for weight, value in weighted) / weight_sum / 5
    present = [float(scores[key]) for key in keys if scores.get(key) is not None]
    if not present:
        return None
    return sum(present) / len(present) / 5


def aggregate_reward(
    *,
    brief: str,
    validation: dict[str, Any],
    deterministic: dict[str, Any] | None = None,
    judge: dict[str, Any] | None = None,
    weights: RewardWeights | None = None,
) -> RewardRecord:
    profile = select_profile(brief)
    weights = weights or RewardWeights()
    if not validation.get("json_parse_valid"):
        return RewardRecord(-1.0, profile, None, None, None, 0.0, True, "invalid_json")
    if not validation.get("schema_valid"):
        return RewardRecord(-0.7, profile, None, None, None, 0.0, True, "invalid_schema")
    if not validation.get("compiled"):
        return RewardRecord(-0.8, profile, None, None, None, 0.0, True, "unrenderable")
    if judge is None:
        raise RuntimeError("A compiled deck requires the multimodal judge. Refusing a compiler-only reward.")
    scores = judge["scores"]
    local_weights = profile_weights(profile)
    semantic = _mean(scores, SEMANTIC_KEYS, local_weights)
    visual = _mean(scores, VISUAL_KEYS, local_weights)
    if semantic is None or visual is None:
        raise RuntimeError("The judge returned no applicable semantic or visual scores")
    measured = deterministic or {}
    pieces = [
        float(measured.get("geometry_score", 1.0)),
        float(measured.get("contrast_score", 1.0)),
        float(measured.get("typography_score", 1.0)),
        float(measured.get("numeric_fidelity", 1.0)),
        1.0 if validation.get("renderer_compatible") else 0.5,
    ]
    structural = sum(pieces) / len(pieces)
    penalty = 0.0
    if int(measured.get("low_contrast_text_count") or 0) > 0:
        penalty += min(0.25, 0.08 * int(measured["low_contrast_text_count"]))
    if int(measured.get("text_overflow_count") or 0) > 0:
        penalty += min(0.2, 0.05 * int(measured["text_overflow_count"]))
    missing_numbers = measured.get("missing_numbers") or []
    if missing_numbers:
        penalty += min(0.45, 0.12 * len(missing_numbers))
    factual = scores.get("factual_fidelity")
    if factual is not None and float(factual) <= 1:
        penalty += 0.35
    slide_scores = [float(item["score"]) for item in judge.get("slide_evaluations") or [] if item.get("score") is not None]
    if slide_scores and min(slide_scores) <= 1:
        penalty += 0.15
    total = weights.deterministic * structural + weights.semantic * semantic + weights.visual * visual - penalty
    total = max(-1.0, min(1.0, total))
    return RewardRecord(
        round(total, 6),
        profile,
        round(structural, 6),
        round(semantic, 6),
        round(visual, 6),
        round(penalty, 6),
        False,
        "scored",
        {"weights": {"D": weights.deterministic, "S": weights.semantic, "V": weights.visual}, "profile_weights": local_weights},
    )
