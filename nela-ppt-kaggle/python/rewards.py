"""Phase I GRPO reward. Scores raw completions. Does not repair JSON."""

from __future__ import annotations

from dataclasses import dataclass

from nela_validator import InfrastructureError, NelaPresentationValidator, ValidationResult

WEIGHTS = {
    "syntax": 0.15,
    "schema": 0.30,
    "semantic": 0.25,
    "completeness": 0.20,
    "constraints": 0.10,
}
SCHEMA_INVALID_CAP = WEIGHTS["syntax"]


@dataclass
class RewardBreakdown:
    syntax: float
    schema: float
    semantic: float
    completeness: float
    constraints: float
    total: float
    capped: bool

    def as_dict(self) -> dict[str, float | bool]:
        return {
            "syntax": self.syntax,
            "schema": self.schema,
            "semantic": self.semantic,
            "completeness": self.completeness,
            "constraints": self.constraints,
            "total": self.total,
            "capped": self.capped,
        }


def completion_text(completion: object) -> str:
    if isinstance(completion, str):
        return completion
    if isinstance(completion, list) and completion:
        content = completion[0].get("content") if isinstance(completion[0], dict) else None
        if isinstance(content, str):
            return content
    if isinstance(completion, dict) and isinstance(completion.get("content"), str):
        return str(completion["content"])
    return str(completion)


def reward_from_result(result: ValidationResult) -> RewardBreakdown:
    if result.infrastructure_error:
        raise InfrastructureError(str(result.infrastructure_error))
    syntax = 1.0 if result.json_parse_valid else 0.0
    schema = 1.0 if result.schema_valid else 0.0
    semantic = 1.0 if result.semantic_valid else 0.0
    completeness = 1.0 if result.complete else 0.0
    constraints = 1.0 if result.schema_valid else 0.0
    total = (
        WEIGHTS["syntax"] * syntax
        + WEIGHTS["schema"] * schema
        + WEIGHTS["semantic"] * semantic
        + WEIGHTS["completeness"] * completeness
        + WEIGHTS["constraints"] * constraints
    )
    capped = False
    if not result.schema_valid:
        total = min(total, SCHEMA_INVALID_CAP)
        capped = True
    return RewardBreakdown(syntax, schema, semantic, completeness, constraints, round(total, 6), capped)


class NelaJsonReward:
    def __init__(self, validator: NelaPresentationValidator):
        self.validator = validator

    def score_batch(self, completions: list[object], metadata: dict | list[dict] | None = None) -> list[RewardBreakdown]:
        texts = [completion_text(item) for item in completions]
        counts: list[int] | None = None
        kinds: list[str] | None = None
        if isinstance(metadata, list):
            counts = [int(item["expected_slide_count"]) for item in metadata if "expected_slide_count" in item] or None
            kinds = [str(item.get("task_kind", "auto")) for item in metadata]
            if counts is not None and len(counts) != len(texts):
                counts = None
        elif isinstance(metadata, dict) and "expected_slide_count" in metadata:
            counts = [int(metadata["expected_slide_count"])] * len(texts)
            kinds = [str(metadata.get("task_kind", "auto"))] * len(texts)
        results = self.validator.validate_batch(
            texts,
            expected_slide_count=counts,
            kind=kinds or "auto",
        )
        return [reward_from_result(result) for result in results]

    def trl_reward(self, prompts: list, completions: list, completion_ids: list | None = None, trainer_state: object = None, **kwargs: object) -> list[float]:
        """Signature used by TRL 0.29 GRPOTrainer._calculate_rewards."""
        del prompts, completion_ids, trainer_state
        texts = [completion_text(item) for item in completions]
        counts = kwargs.get("expected_slide_count")
        kinds = kwargs.get("task_kind")
        results = self.validator.validate_batch(
            texts,
            expected_slide_count=counts if isinstance(counts, list) else None,
            kind=kinds if isinstance(kinds, list) else "auto",
        )
        return [reward_from_result(result).total for result in results]


def zero_variance_fraction(groups: list[list[float]]) -> float:
    if not groups:
        return 0.0
    flat = 0
    for group in groups:
        if len(set(round(value, 6) for value in group)) <= 1:
            flat += 1
    return flat / len(groups)
