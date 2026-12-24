"""Held-out comparison helpers. This module does not update weights."""

from __future__ import annotations

from collections import Counter


def summarize(records: list[dict]) -> dict:
    totals = [float(item["total"]) for item in records]
    reasons = Counter(item.get("reason", "") for item in records)
    return {
        "n": len(records),
        "mean_reward": round(sum(totals) / len(totals), 4) if totals else None,
        "reasons": dict(reasons),
    }


def preference_tally(choices: list[str]) -> dict[str, int]:
    allowed = {"sft", "grpo", "tie"}
    unknown = [choice for choice in choices if choice not in allowed]
    if unknown:
        raise ValueError(f"Preference labels must be sft, grpo, or tie: {unknown}")
    return dict(Counter(choices))
