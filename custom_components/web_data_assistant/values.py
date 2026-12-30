"""Convert extracted values once, before publishing them to Home Assistant."""

from __future__ import annotations

import math
import re
import unicodedata
from datetime import UTC, date, datetime, tzinfo
from decimal import Decimal, InvalidOperation
from email.utils import parsedate_to_datetime
from itertools import islice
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

_NUMBER_LIMIT = 256
_SEARCH_LIMIT = 4096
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
    "CHF": "Fr",
    "SEK": "kr",
    "NOK": "kr",
    "DKK": "kr",
    "PLN": "zł",
    "ZAR": "R",
}
_GROUP = re.compile(r"[0-9]{1,3}(?: [0-9]{3})+")
_INDIAN_GROUP = re.compile(r"[0-9]{1,2}(?:,[0-9]{2})+,[0-9]{3}")
_ON = {"1", "true", "yes", "on", "open", "active"}
_OFF = {"0", "false", "no", "off", "closed", "inactive"}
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


def is_price_unit(unit: str) -> bool:
    """A price is a measurement, not cumulative consumption or a balance."""
    currency = unit.partition("/")[0]
    return (
        currency in {"kr", "zł", "p"}
        or currency in _CURRENCY_SYMBOLS
        or (len(currency) == 1 and unicodedata.category(currency) == "Sc")
    )


def number_format(sample: Any, unit: str | None) -> str:
    """Learn punctuation from one textual reading. JSON numbers are already native."""
    if not isinstance(sample, str):
        return "auto"
    # Inspect only the numeric token, not separators in a unit or currency.
    match = re.search(r"[.,]?[0-9][0-9., ]*", sample)
    if match:
        body = match[0].strip()
        if "." in body and "," in body:
            return "decimal_dot" if body.rfind(".") > body.rfind(",") else "decimal_comma"
        for sep, direct, grouped in (
            (".", "decimal_dot", "decimal_comma"),
            (",", "decimal_comma", "decimal_dot"),
        ):
            if body.count(sep) > 1:
                return grouped
            if sep in body and not re.fullmatch(r"[1-9]\d{0,2}[.,]\d{3}", body):
                return direct
    # Integer samples alone give no evidence for a separator. Only use
    # currency conventions where the setup UI can show a specific default.
    currency = (unit or "").split("/")[0]
    if currency in {"GBP", "INR", "£", "₹"} or re.search(r"£|₹|GBP|INR", sample):
        return "decimal_dot"
    return "auto"


def _normalise_number(text: str, unit: str | None, fmt: str) -> str:
    """Remove a known suffix and verify grouping before dropping separators."""
    if len(text) > _NUMBER_LIMIT:
        raise ValueError(_INVALID_NUMBER)
    text = " ".join(text.split()).replace("−", "-").replace("µ", "μ")
    unit = (unit or "").replace("µ", "μ")
    text = text.replace("º", "°")
    if unit == "kWh" and text.endswith("kwh"):
        text = text[:-3] + "kWh"
    if unit == "km/h" and text.endswith("kph"):
        text = text[:-3] + "km/h"
    if unit == "m³" and text.endswith("m3"):
        text = text[:-2] + "m³"
    if unit == "m²" and text.endswith("m2"):
        text = text[:-2] + "m²"
    if unit in ("PLN", "NOK", "SEK", "DKK") and text.endswith(_CURRENCY_SYMBOLS[unit]):
        text = text.removesuffix(_CURRENCY_SYMBOLS[unit]).rstrip()
    currency, slash, denominator = unit.partition("/")
    if fmt == "auto":
        fmt = number_format(text, unit)
    if unit and text.endswith(unit):
        text = text.removesuffix(unit).rstrip()
    elif unit in ("°C", "°F") and text.endswith("°"):
        text = text[:-1].rstrip()
    elif slash and is_price_unit(currency) and text.endswith("/" + denominator):
        text = text.removesuffix("/" + denominator).rstrip()
    elif not unit and text.endswith("%"):
        text = text[:-1].rstrip()
    sign = ""
    if text.startswith(("+", "-")):
        sign, text = text[0], text[1:].lstrip()
    if text.startswith("US$"):
        text = "USD" + text[3:]
    symbol = None
    if text[:3] in _CURRENCY_SYMBOLS:
        code = text[:3]
        if unit and currency not in (code, _CURRENCY_SYMBOLS[code]):
            raise ValueError(
                "Check the currency code and unit. Currency conversion is not supported."
            )
        currency, text = code, text[3:].lstrip()
    elif text and unicodedata.category(text[0]) == "Sc":
        symbol, text = text[0], text[1:].lstrip()
    elif text and unicodedata.category(text[-1]) == "Sc":
        symbol, text = text[-1], text[:-1].rstrip()
    if symbol and unit:
        currency = currency.strip()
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
    if fmt == "auto" and re.fullmatch(r"[1-9]\d{0,2}[.,]\d{3}", body):
        raise ValueError("Ambiguous number. Choose decimal point or decimal comma.")
    decimal = "," if fmt == "decimal_comma" else "."
    grouping = "," if decimal == "." else "."
    whole, point, fraction = body.partition(decimal)
    if point and not fraction.isdigit():
        raise ValueError(_INVALID_NUMBER)
    if grouping in whole and " " in whole:
        raise ValueError(_INVALID_NUMBER)
    if (currency in ("INR", "₹") or symbol == "₹") and _INDIAN_GROUP.fullmatch(whole):
        whole = whole.replace(",", "")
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


_TOKEN = re.compile(
    r"(?:(?<!\d)−\s*|(?:^|(?<=[:=(]))\s*[+-]\s*|(?<!\w)-|(?<!\d)\+)?(?:(?:US\$|[£$€¥₹]|(?<![A-Za-z])(?:GBP|USD|EUR|INR|JPY))\s*(?:[-+−]\s*)?)?(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)*|[.,]\d+)(?:[eE][+-]?\d+)?(?:\s*p(?:/kWh)?(?![/\w]))?"
)


def numeric_sample(value: Any, config: WebDataEntityConfig) -> Any:
    """Select a specific occurrence only when the user explicitly chose one."""
    if config.number_index is not None:
        if not isinstance(value, str):
            raise ValueError("Choose a text reading to extract a number.")
        # Read ahead by one maximum token so the search boundary cannot
        # silently turn a price like 12.99 into 12 or drop its exponent.
        tokens = _TOKEN.finditer(value, 0, _SEARCH_LIMIT + _NUMBER_LIMIT)
        token = next(islice(tokens, config.number_index, None), None)
        if token is None or token.start() >= _SEARCH_LIMIT:
            raise ValueError("The selected number is missing from this text.")
        value = token[0]
    return value


def read_number(value: Any, config: WebDataEntityConfig, fmt: str) -> int | float:
    """Read one operand before aggregation or optional final rounding."""
    unit = config.unit
    if config.pence:
        if not isinstance(value, str) or not re.search(r"\d\s*p(?:/kWh)?$", value.strip()):
            raise ValueError("Expected a price in pence.")
        unit = "p/kWh" if unit == "GBP/kWh" else "p"
    number = parse_number(value, unit, fmt)
    return float(Decimal(str(number)) / 100) if config.pence else number


def switch_words(config: WebDataEntityConfig) -> tuple[set[str], set[str]]:
    """Combine the built-in words with custom labels and reject collisions."""
    on = {word.strip().casefold() for word in config.on_words}
    off = {word.strip().casefold() for word in config.off_words}
    if not config.custom_words_only:
        on.update(_ON)
        off.update(_OFF)
    elif not on or not off:
        raise ValueError("Enter at least one word for each state or include the standard words.")
    if on & off or "" in on or "" in off:
        raise ValueError("Choose different, non-empty words for on and off.")
    return on, off


def _date(text: str, fmt: str) -> date:
    if fmt == "iso":
        if re.fullmatch(r"\d{1,2} [A-Za-z]+ \d{4}|[A-Za-z]+ \d{1,2}, \d{4}", text):
            parts = text.replace(",", "").split()
            if parts[0].isalpha():
                parts[0], parts[1] = parts[1], parts[0]
            months = "january february march april may june july august september october november december".split()
            month = next((i for i, m in enumerate(months, 1) if parts[1].lower() in (m, m[:3])), 0)
            return date(int(parts[2]), month, int(parts[0]))
        return date.fromisoformat(text)
    match = re.fullmatch(r"(\d{1,2})([/.-])(\d{1,2})\2(\d{4})", text)
    if not match:
        raise ValueError
    a, _, b, year = match.groups()
    day, month = (a, b) if fmt == "day_first" else (b, a)
    return date(int(year), int(month), int(day))


def _timestamp(text: str, fmt: str, zone: tzinfo | None, repeated: str) -> datetime:
    if fmt != "auto" or re.fullmatch(r"-?(?:\d{10}|\d{13})(?:\.\d+)?", text):
        if not re.fullmatch(r"-?\d{1,15}(?:\.\d+)?", text):
            raise ValueError
        millis = fmt == "unix_ms" or (fmt == "auto" and len(text.lstrip("-").split(".")[0]) == 13)
        return datetime.fromtimestamp(float(text) / (1000 if millis else 1), UTC)
    if re.match(r"^(?:[A-Za-z]{3}, )?\d{1,2} [A-Za-z]{3} \d{4} ", text):
        timestamp = parsedate_to_datetime(text)
        if timestamp.tzinfo is None:
            # email.utils returns naive times for both -0000 and unknown names.
            suffix = re.split(r"\d{1,2}:\d\d(?::\d\d)?", text, maxsplit=1)[-1].strip()
            if suffix == "-0000":
                return timestamp.replace(tzinfo=UTC)
            if suffix:
                raise ValueError
    else:
        timestamp = datetime.fromisoformat(text)
    if timestamp.tzinfo is not None:
        return timestamp
    if zone is None or not re.search(r"[Tt ]\d{2}", text):
        raise ValueError
    # A clock change can skip a local time or map it to two different instants.
    local = timestamp.replace(tzinfo=zone, fold=int(repeated == "second"))
    if local.astimezone(UTC).astimezone(zone).replace(tzinfo=None) != timestamp or (
        repeated == "reject" and local.utcoffset() != local.replace(fold=1).utcoffset()
    ):
        raise ValueError
    return local


def round_reading(value: Any, decimals: int | None) -> Any:
    """Return integral readings at zero precision in previews and polls."""
    if decimals is None or type(value) not in (int, float):
        return value
    return round(value) if decimals == 0 else round(value, decimals)


def convert_value(value: Any, config: WebDataEntityConfig, zone: tzinfo | None = None) -> Any:
    """Return a HA native value or a user-facing, data-free extraction error."""
    kind = config.value_type
    if value is None or kind == VALUE_JSON:
        return value
    if kind == VALUE_NUMBER or config.unit or config.state_class:
        # Legacy page selections and numeric strings were saved as text with a unit.
        return read_number(numeric_sample(value, config), config, config.number_format)
    if kind in (VALUE_BOOLEAN, VALUE_BINARY):
        text = str(value).strip().casefold()
        on, off = switch_words(config)
        if config.word_match != "exact":
            # Match longer configured phrases before their component words.
            # Unrecognised negation is ambiguous, not evidence for either state.
            pattern = "|".join(re.escape(w) for w in sorted(on | off, key=len, reverse=True))
            start = r"(?<!\w)" if config.word_match == "contains" else "^"
            end = "" if config.word_match == "literal_prefix" else r"(?!\w)"
            states = set()
            cursor = 0
            for match in re.finditer(start + "(?:" + pattern + ")" + end, text):
                if re.search(
                    r"(?:\bnot|\bnever|\bno|n['’]t)\s+(?:(?:currently|yet|presently|fully|longer|completely|normally)\s+)?$",
                    text[cursor : match.start()],
                ):
                    raise ValueError("Choose explicit words for a negated on/off state.")
                cursor = match.end()
                states.add(match[0] in on)
                if len(states) > 1:
                    break
            if len(states) != 1:
                raise ValueError("The on/off words need to match exactly one state.")
            active = states.pop()
        elif text in on:
            active = True
        elif text in off:
            active = False
        else:
            raise ValueError("Expected an on/off, yes/no, open/closed, true/false or 1/0 value.")
        return active if kind == VALUE_BINARY else str(active).lower()
    if kind == VALUE_DATE:
        try:
            return _date(str(value).strip(), config.date_format)
        except ValueError as err:
            raise ValueError(
                "Expected a date in the selected order. Check the date format."
            ) from err
    if kind == VALUE_TIMESTAMP:
        try:
            return _timestamp(str(value).strip(), config.time_format, zone, config.repeated_hour)
        except (ValueError, OverflowError, OSError, TypeError) as err:
            raise ValueError(
                "Check the timestamp format. For clock changes, include a time zone offset."
            ) from err
    if isinstance(value, (dict, list)):
        raise ValueError("Choose a single value or store structured data as an attribute.")
    return str(value)
