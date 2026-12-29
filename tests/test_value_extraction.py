"""Regression coverage for conversions and dynamic extraction."""

from datetime import UTC, date, datetime

import pytest

from custom_components.web_data_assistant.extraction import (
    discover_page_data,
    extract_html_entities,
    extract_json_entities,
    find_html_text_matches,
)
from custom_components.web_data_assistant.models import WebDataEntityConfig as Entity
from custom_components.web_data_assistant.values import convert_value, parse_number


@pytest.mark.parametrize(
    ("raw", "unit", "fmt", "expected"),
    [
        ("14.6 °C", "°C", "auto", 14.6),
        ("−4,2°C", "°C", "auto", -4.2),
        ("£1,234.56", "GBP", "auto", 1234.56),
        ("€1.234,56", "EUR/kWh", "auto", 1234.56),
        ("$99", "CAD", "auto", 99),
        ("1.234,56 €", None, "auto", 1234.56),
        ("1 234,56", None, "auto", 1234.56),
        ("87%", "%", "auto", 87),
        ("1,234", None, "decimal_dot", 1234),
        ("1,234", None, "decimal_comma", 1.234),
        ("1.234.567", None, "auto", 1234567),
        ("-1.5e-2", None, "auto", -0.015),
        (1.234, "kWh", "auto", 1.234),
        ("0.001", None, "auto", 0.001),
    ],
)
def test_numeric_cleanup(raw, unit, fmt, expected):
    assert parse_number(raw, unit, fmt) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "N/A",
        "NaN",
        "1,234",
        "1.2.3",
        "no data 12",
        "9 - 10",
        "",
        None,
        True,
        "12 °F",
        "22%",
        "1e999",
        "123 45",
        float("inf"),
        "23,45,678",
        "1234.5.6",
        {},
        [],
    ],
)
def test_invalid_or_ambiguous_values_never_reach_ha(raw):
    with pytest.raises(ValueError):
        parse_number(raw, "°C")


def test_native_types_require_a_timezone_and_recognised_boolean():
    day = Entity("d", "Day", value_type="date")
    time = Entity("t", "Time", value_type="timestamp")
    door = Entity("b", "Door", value_type="binary")
    assert convert_value("2026-01-02", day) == date(2026, 1, 2)
    assert convert_value("2026-01-02T03:04:00Z", time) == datetime(2026, 1, 2, 3, 4, tzinfo=UTC)
    assert convert_value("on", door) is True
    assert convert_value(0, door) is False
    for raw, config in [("2026-01-02T03:04", time), ("unknown", door), ("2026-02-31", day)]:
        with pytest.raises(ValueError):
            convert_value(raw, config)


@pytest.mark.parametrize(
    ("op", "result"),
    [
        ("first", 12),
        ("last", 9),
        ("count", 3),
        ("min", 5),
        ("max", 12),
        ("sum", 26),
        ("average", 26 / 3),
    ],
)
def test_page_and_json_operations_are_consistent(op, result):
    config = Entity(
        "x",
        "Reading",
        value_type="number",
        unit="°C",
        path="/items",
        operation=op,
        item_path="/temp" if op != "count" else None,
    )
    data = {"items": [{"temp": "12°C"}, {"temp": "5°C"}, {"temp": "9°C"}]}
    assert extract_json_entities(data, [config]).values == {"x": result}
    page = Entity("x", "Reading", value_type="number", unit="°C", selector="i", operation=op)
    assert extract_html_entities("<i>12°C</i><i>5°C</i><i>9°C</i>", [page]).values == {"x": result}


def test_where_filter_survives_reordering_and_rejects_duplicate_matches():
    config = Entity(
        "x",
        "Dublin",
        value_type="number",
        path="",
        operation="unique",
        filter_path="/name",
        filter_value="Dublin",
        item_path="/reading~1value",
    )
    dublin = {"name": "Dublin", "reading/value": 14}
    cork = {"name": "Cork", "reading/value": 15}
    for rows in ([cork, dublin], [dublin, cork, {}]):
        assert extract_json_entities(rows, [config]).values["x"] == 14
    for rows in ([cork], [dublin, dublin], []):
        assert "x" in extract_json_entities(rows, [config]).extraction_errors


def test_strict_flexible_and_dynamic_lists():
    entities = [
        Entity("x", "Strict", selector="li", expected_match_count=1),
        Entity("y", "Flexible", selector="li"),
        Entity("z", "Last", selector="li", operation="last"),
    ]
    result = extract_html_entities("<li>A</li><li>B</li>", entities)
    assert result.values == {"y": "A", "z": "B"}
    assert "match count changed" in result.extraction_errors["x"]


def test_page_discovery_roundtrips_without_running_scripts():
    html = """<script type="application/ld+json">{"offers":{"price":"£12.99"}}</script>
        <script type="application/json">{"foo":123}</script>
        <script>throw new Error("never")</script><meta property="x" content="ok">
        <a href="/item">Visit</a><input value="yes"><input type=password value="secret">
        <input type=hidden value="secret"><img src="photo"><time datetime="2026-12-29"></time>"""
    choices = discover_page_data(html)
    assert "secret" not in str(choices)
    assert "never" not in str(choices)
    for i, choice in enumerate(choices):
        config = Entity(
            str(i),
            "Reading",
            selector=choice["selector"],
            index=choice["index"],
            embedded_path=choice.get("embedded_path"),
            attribute=choice.get("attribute"),
        )
        assert extract_html_entities(html, [config]).values[str(i)] == choice["text"]
    assert {item["text"] for item in choices} == {
        "£12.99",
        "123",
        "ok",
        "/item",
        "yes",
        "photo",
        "2026-12-29",
    }


def test_split_price_and_pasted_whitespace_match():
    html = "<main><p>£12<span>.99</span></p><p>Mostly sunny today</p></main>"
    (price,) = find_html_text_matches(html, "£12.99")
    assert price.text == "£12.99"
    assert (
        extract_html_entities(
            html,
            [
                Entity(
                    "x",
                    "Price",
                    selector=price.selector,
                    index=price.index,
                    value_type="number",
                    unit="GBP",
                )
            ],
        ).values["x"]
        == 12.99
    )
    assert find_html_text_matches(html, "Mostly  sunny\ttoday")[0].tag == "p"


def test_optional_attributes_are_omitted_and_reserved_names_aliased():
    config = Entity(
        "station",
        "Station",
        path="/temp",
        attributes={
            "rain": "/rain",
            "icon": "/image",
            "web_icon": "/other",
            "data": "/station",
            "friendly_name": "/name",
            "source_available": "/available",
        },
        optional_attributes=["rain"],
        value_type="number",
    )
    data = {
        "temp": 21,
        "station": "Dublin",
        "image": "spoof",
        "other": "ok",
        "name": "spoof",
        "available": False,
    }
    attrs = extract_json_entities(data, [config]).attributes["station"]
    assert attrs == {
        "web_web_icon": "spoof",
        "web_icon": "ok",
        "data": "Dublin",
        "web_friendly_name": "spoof",
        "web_source_available": False,
    }
    config.optional_attributes.clear()
    assert "station" in extract_json_entities(data, [config]).extraction_errors


def test_empty_and_structured_list_results_never_become_text_states_by_accident():
    first = Entity("x", "First", path="", operation="first")
    count = Entity("n", "Count", path="", operation="count", value_type="number")
    for rows in [[], [{"ok": 1}]]:
        result = extract_json_entities(rows, [first, count])
        assert result.values == {"n": len(rows)}
        assert "x" in result.extraction_errors


def test_filter_matches_json_booleans_and_skips_missing_fields():
    entity = Entity(
        "x",
        "Match",
        path="",
        operation="unique",
        filter_path="/active",
        filter_value="true",
        item_path="/value",
    )
    result = extract_json_entities(
        [{}, {"active": False}, {"active": True, "value": "Switched"}], [entity]
    )
    assert result.values == {"x": "Switched"}


def test_nonfinite_embedded_data_fails_safely():
    html = '<script type="application/json">{"reading":NaN}</script>'
    assert discover_page_data(html) == []
    reading = Entity("x", "Price", selector="script", embedded_path="/reading", value_type="number")
    result = extract_html_entities(html, [reading])
    assert "x" in result.extraction_errors
    assert "NaN" not in result.extraction_errors["x"]


@pytest.mark.parametrize(
    ("raw", "unit"),
    [
        ("£12.5", "°C"),
        ("1.234,56 €", "GBP"),
        ("$12", "€"),
        ("£12.5", "%"),
        ("£12.5", "PPM"),
        ("$10", "CHF"),
    ],
)
def test_currency_never_becomes_a_different_measurement(raw, unit):
    with pytest.raises(ValueError, match="currency"):
        parse_number(raw, unit)


def test_inline_word_fragments_and_block_separators_round_trip():
    html = "<div><p>Temper<span>ature</span><br>now</p><p>Partly<br>cloudy</p></div>"
    for text in ("Temperature now", "Partly cloudy", "Temperature now Partly cloudy"):
        (match,) = find_html_text_matches(html, text)
        assert match.text == text
        reading = Entity("x", "Reading", selector=match.selector, index=match.index)
        assert extract_html_entities(html, [reading]).values["x"] == text
