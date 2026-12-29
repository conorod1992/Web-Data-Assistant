"""Shared JSON decoding for APIs, embedded scripts and JSON request bodies."""

from __future__ import annotations

import json
import math
from typing import Any


def _reject_non_standard_json_constant(value: str) -> None:
    """Reject NaN and Infinity constants that are not valid JSON."""
    raise ValueError(f"Invalid JSON constant: {value}")


def _finite_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("JSON number is out of range")
    return number


def load_json(text: str) -> Any:
    """Reject non-standard JSON and numbers that would overflow an HA state."""
    return json.loads(
        text.removeprefix("\ufeff"),
        parse_constant=_reject_non_standard_json_constant,
        parse_float=_finite_float,
    )
