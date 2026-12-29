"""Character sets, payload validation and number conversion at the boundary."""

import codecs
import sys

import pytest

from custom_components.web_data_assistant.client import (
    WebDataResponseError,
    decode_body,
    request_headers_for,
)
from custom_components.web_data_assistant.json_data import load_json
from custom_components.web_data_assistant.models import WebDataEntityConfig
from custom_components.web_data_assistant.values import convert_value, parse_number


@pytest.mark.parametrize(
    ("mark", "codec"),
    [
        (codecs.BOM_UTF16_LE, "utf-16-le"),
        (codecs.BOM_UTF16_BE, "utf-16-be"),
        (codecs.BOM_UTF32_LE, "utf-32-le"),
        (codecs.BOM_UTF32_BE, "utf-32-be"),
    ],
)
def test_byte_order_wins_over_incorrect_http_charset(mark, codec):
    body = mark + '{"value":"£2.50 ⛅"}'.encode(codec)
    assert load_json(decode_body(body, "ascii", True)) == {"value": "£2.50 ⛅"}


@pytest.mark.parametrize("headers", [{}, {"CONTENT-TYPE": "  "}])
def test_custom_content_type_cannot_be_implicit(headers):
    with pytest.raises(WebDataResponseError, match="Content-Type"):
        request_headers_for("POST", headers, "x", "custom")


def test_declared_json_rejects_nonfinite_values_but_auto_preserves_plain_text():
    payload = '{"volume": 1e9999}'
    with pytest.raises(ValueError, match="out of range"):
        load_json(payload)
    with pytest.raises(WebDataResponseError, match="valid JSON"):
        request_headers_for("POST", {}, payload, "json")
    assert request_headers_for("POST", {}, "[draft]", "auto") == {
        "Content-Type": "text/plain; charset=utf-8"
    }


@pytest.mark.parametrize(
    ("text", "unit", "number"),
    [
        (" 15 %", None, 15),
        ("€ −1.234,56", "EUR", -1234.56),
        ("$+1,234.56", "USD/kWh", 1234.56),
        ("0.076e+2", None, 7.6),
        ("-1 234 567,8", "kg", -1234567.8),
        ("1e-308", None, 1e-308),
    ],
)
def test_valid_number_limits(text, unit, number):
    assert parse_number(text, unit) == number


@pytest.mark.parametrize(
    "value", ["3" * 257, "1,23.4.5", "1 234,567.8", "1.", "1e-309", "1e201", "-."]
)
def test_malformed_numbers_do_not_become_a_partial_reading(value):
    with pytest.raises(ValueError, match="finite number"):
        parse_number(value)


def test_native_integer_beyond_python_string_limit_uses_safe_error():
    limit = sys.get_int_max_str_digits()
    if not limit:
        pytest.skip("Integer string limit disabled")
    with pytest.raises(ValueError, match="finite number"):
        parse_number(10**limit)


def test_null_is_not_literal_none():
    with pytest.raises(ValueError, match="null"):
        convert_value(None, WebDataEntityConfig("x", "X"))
