"""Check that numbers present in the brief survive into the candidate JSON."""

from __future__ import annotations

import re
from typing import Any


_NUMBER = re.compile(r"(?<![\w.])(\d[\d,]*(?:\.\d+)?%?)(?![\w.])")


def required_numbers(brief: str) -> list[str]:
    found = []
    for match in _NUMBER.findall(brief):
        if match in {"0", "1"}:
            continue
        if match not in found:
            found.append(match)
    return found[:24]


def numeric_fidelity(brief: str, candidate_text: str) -> dict[str, Any]:
    needed = required_numbers(brief)
    present = [number for number in needed if number in candidate_text or number.replace(",", "") in candidate_text]
    missing = [number for number in needed if number not in present]
    coverage = 1.0 if not needed else len(present) / len(needed)
    return {
        "numeric_fidelity": round(coverage, 4),
        "required_numbers": needed,
        "missing_numbers": missing,
    }
