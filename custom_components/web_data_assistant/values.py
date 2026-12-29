"""Convert extracted values once, before publishing them to Home Assistant."""

from __future__ import annotations

import math
import re
import unicodedata
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from .const import (
    VALUE_BINARY,
    VALUE_BOOLEAN,
    VALUE_DATE,
    VALUE_JSON,
    VALUE_NUMBER,
    VALUE_TIMESTAMP,
)
from .models import WebDataEntityConfig

_INVALID_NUMBER = "Expected a finite number. Check the unit and number format."
# A symbol may be shared by several currencies. Never attach a conflicting
# measurement unit to a price or silently convert one currency to another.
_CURRENCY_SYMBOLS = {
    "EUR": "€",
    "GBP": "£",
    "USD": "$",
    "CAD": "$",
    "AUD": "$",
    "NZD": "$",
    "HKD": "$",
    "SGD": "$",
    "MXN": "$",
    "TWD": "$",
    "JPY": "¥",
    "CNY": "¥",
    "INR": "₹",
    "KRW": "₩",
    "RUB": "₽",
    "TRY": "₺",
    "THB": "฿",
    "UAH": "₴",
    "ILS": "₪",
    "VND": "₫",
    "PHP": "₱",
}
_GROUP = re.compile(r"[0-9]{1,3}(?: [0-9]{3})+")
# HA and integration attributes must never be supplied by a remote document.
_RESERVED = {
    "attribution",
    "assumed_state",
    "device_class",
    "entity_picture",
    "friendly_name",
    "icon",
    "restored",
    "state_class",
    "supported_features",
    "unit_of_measurement",
    "last_reset",
    "options",
    "source_available",
    "last_successful_update",
    "source_error",
    "extraction_error",
    "full_value",
    "state_truncated",
    "editable",
    "hidden",
    "entity_id",
}


def attribute_names(config: WebDataEntityConfig) -> dict[str, str]:
    """Map reserved keys to stable aliases, including in legacy configurations."""
    used = set(config.attributes)
    names = {}
    for key in config.attributes:
        name = key
        if key.casefold() in _RESERVED or (key == "data" and config.value_type == VALUE_JSON):
            name = f"web_{key}"
            while name in used:
                name = f"web_{name}"
        used.add(name)
        names[key] = name
    return names


def _normalise_number(text: str, unit: str | None, fmt: str) -> str:
    """Remove a known suffix and verify grouping before dropping separators."""
    if len(text) > 256:
        raise ValueError(_INVALID_NUMBER)
    text = " ".join(text.split()).replace("−", "-")
    if unit and text.endswith(unit):
        text = text.removesuffix(unit).rstrip()
    elif not unit and text.endswith("%"):
        text = text[:-1].rstrip()
    sign = ""
    if text.startswith(("+", "-")):
        sign, text = text[0], text[1:].lstrip()
    symbol = None
    if text and unicodedata.category(text[0]) == "Sc":
        symbol, text = text[0], text[1:].lstrip()
    elif text and unicodedata.category(text[-1]) == "Sc":
        symbol, text = text[-1], text[:-1].rstrip()
    if symbol and unit:
        currency = unit.partition("/")[0].strip()
        if currency != symbol and _CURRENCY_SYMBOLS.get(currency) != symbol:
            raise ValueError(
                "Check the currency symbol and unit. Currency conversion is not supported."
            )
    if not sign and text.startswith(("+", "-")):
        sign, text = text[0], text[1:].lstrip()
    parts = re.fullmatch(r"([0-9., ]+)([eE][+-]?[0-9]{1,3})?", text)
    if not parts:
        raise ValueError(_INVALID_NUMBER)
    body, exponent = parts.groups()
    if fmt == "auto":
        if "." in body and "," in body:
            decimal = "." if body.rfind(".") > body.rfind(",") else ","
        else:
            sep = "," if "," in body else "."
            if body.count(sep) == 1:
                whole, fraction = body.split(sep)
                if len(fraction) == 3 and re.fullmatch(r"[1-9][0-9]{0,2}", whole):
                    raise ValueError("Ambiguous number. Choose decimal point or decimal comma.")
            decimal = sep if body.count(sep) <= 1 else ("." if sep == "," else ",")
    else:
        decimal = "." if fmt == "decimal_dot" else ","
    grouping = "," if decimal == "." else "."
    whole, point, fraction = body.partition(decimal)
    if point and not fraction.isdigit():
        raise ValueError(_INVALID_NUMBER)
    if grouping in whole and " " in whole:
        raise ValueError(_INVALID_NUMBER)
    whole = whole.replace(grouping, " ")
    if " " in whole:
        if not _GROUP.fullmatch(whole):
            raise ValueError(_INVALID_NUMBER)
        whole = whole.replace(" ", "")
    if not whole and not fraction:
        raise ValueError(_INVALID_NUMBER)
    return sign + (whole or "0") + ("." + fraction if point else "") + (exponent or "")


def parse_number(value: Any, unit: str | None = None, fmt: str = "auto") -> int | float:
    """Parse locale-formatted text, leaving actual JSON numbers unambiguous."""
    if isinstance(value, bool) or not isinstance(value, (str, int, float, Decimal)):
        raise ValueError(_INVALID_NUMBER)
    if isinstance(value, str):
        value = _normalise_number(value, unit, fmt)
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError) as err:
        raise ValueError(_INVALID_NUMBER) from err
    if not number.is_finite() or not -308 <= number.adjusted() <= 200:
        raise ValueError(_INVALID_NUMBER)
    if number == number.to_integral_value():
        return int(number)
    result = float(number)
    if not math.isfinite(result):
        raise ValueError(_INVALID_NUMBER)
    return result


def convert_value(value: Any, config: WebDataEntityConfig) -> Any:
    """Return a HA native value or a user-facing, data-free extraction error."""
    kind = config.value_type
    if kind == VALUE_JSON:
        return value
    if kind == VALUE_NUMBER or config.unit or config.state_class:
        # Legacy page selections and numeric strings were saved as text with a unit.
        return parse_number(value, config.unit, config.number_format)
    if kind in (VALUE_BOOLEAN, VALUE_BINARY):
        text = str(value).strip().casefold()
        if text in {"1", "true", "yes", "on", "open", "active"}:
            active = True
        elif text in {"0", "false", "no", "off", "closed", "inactive"}:
            active = False
        else:
            raise ValueError("Expected an on/off, yes/no, open/closed, true/false or 1/0 value.")
        return active if kind == VALUE_BINARY else str(active).lower()
    if kind == VALUE_DATE:
        try:
            return date.fromisoformat(str(value).strip())
        except ValueError as err:
            raise ValueError("Expected a date such as 2026-12-29.") from err
    if kind == VALUE_TIMESTAMP:
        try:
            timestamp = datetime.fromisoformat(str(value).strip())
            if timestamp.tzinfo is None:
                raise ValueError
            return timestamp
        except ValueError as err:
            raise ValueError(
                "Expected an ISO timestamp with a time zone, e.g. 2026-12-29T12:00:00Z."
            ) from err
    if value is None:
        raise ValueError("The selected value is null.")
    if isinstance(value, (dict, list)):
        raise ValueError("Choose a single value or store structured data as an attribute.")
    return str(value)
