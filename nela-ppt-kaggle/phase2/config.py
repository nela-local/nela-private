"""Run configuration. Weights and spend limits are explicit so a notebook cannot drift into compiler-only GRPO."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class RewardWeights:
    deterministic: float = 0.30
    semantic: float = 0.25
    visual: float = 0.45

    def __post_init__(self) -> None:
        total = self.deterministic + self.semantic + self.visual
        if abs(total - 1.0) > 1e-6:
            raise ValueError(f"Reward weights must sum to 1, got {total}")


@dataclass
class JudgeLimits:
    max_judge_requests: int = 40
    max_judge_spend_usd: float | None = None
    judge_concurrency: int = 3
    max_images_per_request: int = 8
    request_timeout_seconds: float = 180
    max_retries: int = 2
    max_completion_tokens: int = 8192
    image_max_edge: int = 1280


@dataclass
class Phase2Config:
    base_model: str = "Qwen/Qwen3.5-0.8B"
    adapter_path: str = ""
    compiler_path: str = ""
    output_dir: str = "phase2_outputs"
    num_generations: int = 4
    temperature: float = 0.7
    max_completion_tokens: int = 2048
    learning_rate: float = 1e-5
    beta: float = 0.04
    stage: str = "smoke"
    train_limit: int = 2
    rubric_version: str = "1.0"
    judge_model: str = "google/gemini-3.8-flash"
    audit_model: str = "openai/gpt-5.4"
    weights: RewardWeights = field(default_factory=RewardWeights)
    limits: JudgeLimits = field(default_factory=JudgeLimits)
    dry_run: bool = False

    def resolved_judge_model(self) -> str:
        return self.judge_model or os.environ.get("OPENROUTER_JUDGE_MODEL") or "google/gemini-3.8-flash"

    def output_path(self) -> Path:
        return Path(self.output_dir)
