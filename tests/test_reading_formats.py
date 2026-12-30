"""Table-driven cases for changing web readings."""

import json
from datetime import UTC, date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from custom_components.web_data_assistant.extraction import (
    extract_html_entities,
    extract_json_entities,
    find_html_text_matches,
    preview_html_selector,
)
from custom_components.web_data_assistant.models import WebDataEntityConfig as Entity
from custom_components.web_data_assistant.values import (
    convert_value,
    numeric_sample,
    parse_number,
)


@pytest.mark.parametrize(
    ("text", "unit", "expected"),
    [
        ("14.6°", "°C", 14.6),
        ("14.6 ºC", "°C", 14.6),
        ("12 m3", "m³", 12),
        ("12 m2", "m²", 12),
        ("129 kr", "SEK", 129),
        ("12,99 zł", "PLN", 12.99),
        ("US$12.99", "USD", 12.99),
        ("28.5p", "p", 28.5),
        ("25.3 p/kWh", "p/kWh", 25.3),
        ("-6.1 °", "°F", -6.1),
        ("GBP 12.99", "GBP", 12.99),
        ("GBP 12.99", "£", 12.99),
        ("USD -12.50", None, -12.5),
        ("€0.25/kWh", "EUR/kWh", 0.25),
        ("-€0.25/kWh", "€/kWh", -0.25),
        ("£.99", "GBP", 0.99),
        ("€,05", "EUR", 0.05),
        ("EUR 0,25 /kWh", "EUR/kWh", 0.25),
        ("£1,049", "GBP", 1049),
        ("₹1,23,456", "INR", 123456),
        ("₹12,34,567.89", None, 1234567.89),
        ("INR 1,23,45,678.95", "INR", 12345678.95),
        ("12 µg/m³", "μg/m³", 12),
        ("12 μg/m³", "µg/m³", 12),
        ("14,6", None, 14.6),
        ("1,234,567.891", None, 1234567.891),
    ],
)
def test_international_readings(text, unit, expected):
    assert parse_number(text, unit) == expected


@pytest.mark.parametrize(
    ("text", "unit"),
    [
        ("GBP 12.99", "EUR"),
        ("€0.25/kWh", "EUR/MWh"),
        ("€0.25/kWh", "USD/kWh"),
        ("12 °F", "°C"),
        ("12°", "K"),
        ("₹1,2,345", "INR"),
        ("12,34,567", "kg"),
        ("GBP 12.99 EUR", "EUR"),
        ("21, 22", None),
        ("21 .22", None),
        ("12 µg/m³", "mg/m³"),
        ("12,345", "kWh"),
    ],
)
def test_never_guess_a_different_currency_quantity_or_ambiguous_value(text, unit):
    with pytest.raises(ValueError):
        parse_number(text, unit)


@pytest.mark.parametrize("gap", [" ", "\n", "\t", "&nbsp;", "<br>"])
def test_preserve_split_prices_in_search_and_polling(gap):
    page = f"<div><span>£12</span>{gap}<b>.99</b></div>"
    (match,) = find_html_text_matches(page, "£12.99")
    assert match.text == "£12.99"
    assert extract_html_entities(
        page, [Entity("p", "Price", selector=match.selector, unit="GBP")]
    ).values == {"p": 12.99}


@pytest.mark.parametrize(
    ("left", "right", "expected", "unit"),
    [
        ("£12 ", ".99", "£12.99", "GBP"),
        ("£12", " .99", "£12.99", "GBP"),
        ("£12. ", " 99", "£12.99", "GBP"),
        ("€12,&nbsp;", "\n99", "€12,99", "EUR"),
    ],
)
def test_price_padding_inside_tags(left, right, expected, unit):
    page = f"<div><span>{left}</span>\n <b>{right}</b></div>"
    (match,) = find_html_text_matches(page, expected)
    assert match.text == expected
    row = Entity("cost", "Cost", selector=match.selector, unit=unit)
    assert extract_html_entities(page, [row]).values == {"cost": 12.99}


def test_page_boundaries_and_hidden_content():
    page = '<div><header>Today</header><main>14</main><b hidden>secret</b><i style="display: none">old</i><em style="visibility:hidden">extra</em></div>'
    assert find_html_text_matches(page, "secret")[0].hidden
    assert find_html_text_matches(page, "Today 14")[0].text == "Today 14"
    assert extract_html_entities(page, [Entity("x", "Now", selector="div")]).values == {
        "x": "Today 14"
    }


@pytest.mark.parametrize(
    "hidden", ["hidden", 'style="DISPLAY: none !important"', 'style="visibility:hidden"']
)
def test_polling_distinguishes_hidden_fixed_and_dynamic_matches(hidden):
    html = (
        f'<div {hidden}><b class="price" data-value="999">999</b></div>'
        '<b class="price">12</b><b class="price">16</b>'
        f'<b class="price" {hidden}>1000</b>'
        '<script hidden type="application/json">{"price": 7}</script>'
    )
    assert find_html_text_matches(html, "999")[0].hidden
    assert preview_html_selector(html, ".price", 0)["text"] == "999"
    assert preview_html_selector(html, ".price", 1)["match_count"] == 4
    rows = [
        Entity("fixed", "Fixed", selector=".price", expected_match_count=4),
        Entity("flexible", "Flexible", selector=".price", index=3),
        Entity("live", "Live", selector=".price", index=1),
        Entity("attr", "Attribute", selector=".price", attribute="data-value"),
        Entity("dynamic", "Dynamic", selector=".price", attribute="data-value", operation="first"),
        Entity("json", "JSON", selector="script", embedded_path="/price", value_type="number"),
        *[
            Entity(op, op, selector=".price", operation=op, value_type="number")
            for op in ("first", "last", "count", "sum", "average")
        ],
    ]
    result = extract_html_entities(html, rows)
    assert not result.extraction_errors
    assert result.values == {
        "fixed": "999",
        "flexible": "1000",
        "live": "12",
        "attr": "999",
        "dynamic": "999",
        "json": 7,
        "first": 12,
        "last": 16,
        "count": 2,
        "sum": 28,
        "average": 14,
    }
    restored = extract_html_entities(html.replace(hidden, ""), rows)
    assert restored.values["fixed"] == "999"
    assert restored.values["count"] == 4
    concealed = extract_html_entities(f"<div hidden>{html}</div>", rows)
    assert "count" not in concealed.values
    assert "All matches are hidden" in concealed.extraction_errors["count"]
    assert extract_html_entities("<p>none</p>", rows).values["count"] == 0
    assert "first" in concealed.extraction_errors
    assert "last" in concealed.extraction_errors


def test_hidden_ancestors_do_not_change_explicit_metadata_or_sibling_identity():
    page = (
        "<head><title>Station</title></head>"
        "<template><b>3</b></template>"
        "<div hidden><b>3</b><b>3</b></div><div><b>3</b><b>3</b></div>"
    )
    assert preview_html_selector(page, "head > title")["text"] == "Station"
    row = Entity("cost", "Cost", selector="b", operation="sum", value_type="number")
    assert extract_html_entities(page, [row]).values == {"cost": 6}


def test_repeated_hour_and_rounding():
    zone = ZoneInfo("Europe/Dublin")
    for mode, hour in [("first", 0), ("second", 1)]:
        row = Entity("a", "Time", value_type="timestamp", repeated_hour=mode)
        assert Entity.from_dict(row.as_dict()) == row
        assert convert_value("2026-10-25 01:30", row, zone).astimezone(UTC).hour == hour
    avg = Entity("avg", "Average", path="/a", value_type="number", operation="average", decimals=2)
    assert extract_json_entities({"a": [10, 14, 19]}, [avg]).values == {"avg": 14.33}


@pytest.mark.parametrize("gap", [" ", " <span></span> "])
def test_preserve_text_and_reject_a_list_as_one_number(gap):
    html = f"<p>Dec 29,{gap}2026</p><b>21,{gap}22</b><dl><dt>Price</dt><dd>12</dd></dl>"
    result = extract_html_entities(
        html,
        [
            Entity("date", "Date", selector="p"),
            Entity("prices", "Prices", selector="b", value_type="number"),
            Entity("labels", "Labels", selector="dl"),
        ],
    )
    assert result.values == {"date": "Dec 29, 2026", "labels": "Price 12"}
    assert result.error_codes == {"prices": "number"}


@pytest.mark.parametrize("operation", ["sum", "min", "max", "average"])
def test_aggregates_do_not_invent_partial_totals_or_misdiagnose_bad_numbers(operation):
    row = Entity(
        "cost", "Cost", path="/list", operation=operation, value_type="number", item_path="/cost"
    )

    def check(*values):
        return extract_json_entities({"list": [{"cost": x} for x in values]}, [row])

    missing = check("9.87", None)
    assert missing.values == {"cost": None} and not missing.extraction_errors
    invalid = check("9.87", "N/A")
    assert invalid.error_codes == {"cost": "number"}
    absent = extract_json_entities({"list": [{}]}, [row])
    assert absent.error_codes == {"cost": "missing_reading"}
    valid = check("9.87", "12.345")
    assert valid.number_formats["cost"] == "decimal_dot"
    assert valid.values["cost"] == pytest.approx(
        {"min": 9.87, "max": 12.345, "average": 11.1075, "sum": 22.215}[operation]
    )
    assert not check("2.5", "3,2").number_formats
    row.number_format = "decimal_comma"
    assert not check("9,87", "12,345").extraction_errors


def test_scraped_number_format_carries_over_to_a_matching_list():
    row = Entity("cost", "Cost", selector="b", operation="sum", unit="kWh", value_type="number")
    sample = extract_html_entities("<b>9.87 kWh</b><b>10 kWh</b>", [row])
    assert sample.values == {"cost": pytest.approx(19.87)}
    row.number_format = sample.number_formats["cost"]
    next_sample = extract_html_entities("<b>12.345 kWh</b><b>10.123 kWh</b>", [row])
    assert next_sample.values == {"cost": pytest.approx(22.468)}


@pytest.mark.parametrize(
    ("page", "query"),
    [
        ("14.6°C", "14.6 °C"),
        ("14.6 °C", "14.6°C"),
        ("12 µg/m³", "12μg/m³"),
        ("£ 12.99", "£12.99"),
        ("75%", "75 %"),
        ("10kWh", "10 kWh"),
    ],
)
def test_unit_spacing_is_relaxed_only_during_lookup(page, query):
    (match,) = find_html_text_matches(f"<p>{page}</p>", query)
    assert match.text == page
    assert not find_html_text_matches("<p>12 34</p>", "1234")


@pytest.mark.parametrize(
    ("kind", "raw", "opts", "expected"),
    [
        ("binary", "Not open today", {"off_words": ["not open"], "word_match": "contains"}, False),
        ("binary", "One lane", {"word_match": "literal_prefix"}, True),
        (
            "binary",
            "Closed on Mondays",
            {
                "word_match": "contains",
                "custom_words_only": True,
                "on_words": ["Open"],
                "off_words": ["Closed"],
            },
            False,
        ),
        (
            "binary",
            "Not currently open",
            {"word_match": "contains", "off_words": ["Not currently open"]},
            False,
        ),
        (
            "boolean",
            "Open today",
            {
                "word_match": "prefix",
                "custom_words_only": True,
                "on_words": ["Open"],
                "off_words": ["Closed"],
            },
            "true",
        ),
        ("binary", "Closed · Opens 9am", {"word_match": "prefix"}, False),
        (
            "binary",
            "Now available here",
            {"word_match": "contains", "on_words": ["available"]},
            True,
        ),
        ("date", "29 December 2026", {}, date(2026, 12, 29)),
        ("date", "Dec 29, 2026", {}, date(2026, 12, 29)),
        (
            "timestamp",
            "Tue, 29 Dec 2026 14:30:00 GMT",
            {},
            datetime(2026, 12, 29, 14, 30, tzinfo=UTC),
        ),
        ("number", "Balance: − 12.99", {"number_index": 0}, -12.99),
        ("number", "Balance: - 12.99", {"number_index": 0}, -12.99),
        ("number", "Balance: £- 12.99", {"number_index": 0, "unit": "GBP"}, -12.99),
        ("number", "- US$12.99", {"number_index": 0, "unit": "USD"}, -12.99),
        ("number", "Range 10 - 15", {"number_index": 1}, 15),
        ("number", "x" * 4094 + "12.99", {"number_index": 0}, 12.99),
        ("number", "x" * 4095 + "1e3", {"number_index": 0}, 1000),
        ("number", "Only 1 234,56 remaining", {"number_index": 0}, 1234.56),
        ("number", "Was £14.99 now £12.99", {"number_index": 1, "unit": "GBP"}, 12.99),
        ("number", "1,234 reviews", {"number_format": "decimal_dot", "number_index": 0}, 1234),
        (
            "number",
            "Was 31p/kWh, now 25.3 p/kWh",
            {"number_index": 1, "unit": "GBP/kWh", "pence": True},
            0.253,
        ),
        ("number", "25.3 p/kWh", {"pence": True, "unit": "GBP/kWh"}, 0.253),
        ("number", "28.5p", {"pence": True, "unit": "GBP", "decimals": 3}, 0.285),
        ("binary", "  Open NOW ", {"on_words": ["Open now"]}, True),
        ("boolean", "SOLD OUT", {"off_words": ["Sold out"]}, "false"),
        ("binary", "open", {"on_words": ["Open now"]}, True),
        ("date", "03/04/2026", {"date_format": "day_first"}, date(2026, 4, 3)),
        ("date", "03.04.2026", {"date_format": "month_first"}, date(2026, 3, 4)),
        ("date", "29-2-2028", {"date_format": "day_first"}, date(2028, 2, 29)),
        ("timestamp", "2026-06-02 12:00", {}, datetime(2026, 6, 2, 11, tzinfo=UTC)),
        ("timestamp", "2026-12-02T12:00", {}, datetime(2026, 12, 2, 12, tzinfo=UTC)),
        ("timestamp", 1700000000, {}, datetime.fromtimestamp(1700000000, UTC)),
        ("timestamp", "1700000000123", {}, datetime.fromtimestamp(1700000000.123, UTC)),
        ("timestamp", 1234, {"time_format": "unix_ms"}, datetime.fromtimestamp(1.234, UTC)),
        ("timestamp", -1, {"time_format": "unix"}, datetime.fromtimestamp(-1, UTC)),
    ],
)
def test_new_types_across_sources_and_saved_definitions(kind, raw, opts, expected):
    zone = ZoneInfo("Europe/Dublin")
    row = Entity("x", "Example", value_type=kind, path="/x", **opts)
    assert Entity.from_dict(row.as_dict()) == row
    assert extract_json_entities({"x": raw}, [row], zone).values == {"x": expected}
    row.selector = "span"
    assert extract_html_entities(f"<span>{raw}</span>", [row], zone).values == {"x": expected}


@pytest.mark.parametrize(
    ("kind", "raw", "opts"),
    [
        ("binary", "closed or open", {"word_match": "contains"}),
        ("binary", "Not currently open", {"word_match": "contains"}),
        ("binary", "Not presently open", {"word_match": "contains"}),
        ("binary", "Not yet closed", {"word_match": "contains"}),
        ("binary", "The store isn't currently open", {"word_match": "contains"}),
        (
            "binary",
            "yes",
            {"custom_words_only": True, "on_words": ["Open"], "off_words": ["Closed"]},
        ),
        ("binary", "Open", {"custom_words_only": True, "on_words": ["Open"]}),
        ("binary", "Opens 9am", {"word_match": "prefix"}),
        ("binary", "One lane blocked", {"word_match": "prefix"}),
        ("binary", "Not open today", {"word_match": "contains"}),
        ("binary", "It isn’t open", {"word_match": "contains"}),
        ("binary", "alone", {"word_match": "contains"}),
        ("number", "x" * 4096 + "12.99", {"number_index": 0}),
        ("number", "x" * 4095 + "2" * 257, {"number_index": 0}),
        ("number", "Only 2", {"number_index": 1}),
        ("number", {"key": 3}, {"number_index": 0}),
        ("number", "£2", {"pence": True, "unit": "GBP"}),
        ("binary", "Reopened now", {"on_words": ["Open now"]}),
        ("binary", "Closed", {"on_words": ["closed"]}),
        ("binary", "yes", {"on_words": ["Free"], "off_words": [" FREE "]}),
        ("timestamp", "2026-03-29 01:30", {}),  # skipped
        ("timestamp", "2026-10-25 01:30", {"repeated_hour": "reject"}),  # repeated
        ("timestamp", "170", {}),
        ("timestamp", "infinity", {"time_format": "unix"}),
        ("timestamp", "999999999999999", {"time_format": "unix"}),
        ("timestamp", "2026-12-01", {}),
        ("date", "03.04/2026", {"date_format": "day_first"}),
        ("date", "04/31/2026", {"date_format": "month_first"}),
    ],
)
def test_bad_dates_and_unrecognised_labels_are_not_silently_converted(kind, raw, opts):
    with pytest.raises(ValueError):
        convert_value(
            raw, Entity("x", "Example", value_type=kind, **opts), ZoneInfo("Europe/Dublin")
        )


@pytest.mark.parametrize(
    "kind", ["text", "boolean", "binary", "number", "date", "timestamp", "json"]
)
def test_null_distinct_from_missing(kind):
    x = Entity("x", "Gust", path="/gust", value_type=kind)
    result = extract_json_entities({"gust": None}, [x])
    assert result.values == {"x": None}
    assert not result.extraction_errors
    assert extract_json_entities({}, [x]).error_codes == {"x": "missing_reading"}


@pytest.mark.parametrize(
    "case", json.loads(Path(__file__).with_name("reading_cases.json").read_text(encoding="utf-8"))
)
def test_shared_number_choices(case):
    raw, tokens, values, *units = case
    for i, token in enumerate(tokens):
        row = Entity("x", "X", value_type="number", number_index=i, unit=next(iter(units), None))
        assert numeric_sample(raw, row).strip() == token
        assert convert_value(raw, row) == values[i]
    row.number_index = len(tokens)
    with pytest.raises(ValueError):
        numeric_sample(raw, row)
    if units and units[0] != "GBP":
        row.number_index = None
        assert convert_value(raw, row) == values[0]


@pytest.mark.parametrize(
    ("html", "expected"),
    [
        ("Dec 29<span>, </span>2026", "Dec 29, 2026"),
        ("£4<span>, </span>8 left", "£4, 8 left"),
        ("£4<span>, </span>18 left", "£4, 18 left"),
        ("0.<span> 0</span>", "0. 0"),
        ("0<span> .</span>", "0 ."),
        ("Room 1<span>. </span>21 °C", "Room 1. 21 °C"),
        ("<div>£12</div>\n<div>.99</div>", "£12.99"),
        ("<div>€12</div><div>,99</div>", "€12,99"),
        ("<div>£12</div><div>.99 extra</div>", "£12 .99 extra"),
        ("<div>Room 1.</div><div>21 °C</div>", "Room 1. 21 °C"),
        ("<li>£12</li><li>.99</li>", "£12.99"),
        ("<td>£12</td><td>.99</td>", "£12.99"),
        ("<p>£12</p><p>.99</p>", "£12.99"),
        ("<div>£12</div><span>.99</span>", "£12.99"),
        ("<span>£12</span><div>.99</div>", "£12.99"),
        ("<p>£12</p><p>.99 extra</p>", "£12 .99 extra"),
        ("<td>12</td><td>.99</td>", "12 .99"),
        ("<tr><td>£12</td></tr><tr><td>.99</td></tr>", "£12 .99"),
        ("<li>£12</li><li></li><li>.99</li>", "£12 .99"),
        ("<p>12</p><p>99</p>", "12 99"),
        ("<p>£12</p><li>.99</li>", "£12 .99"),
        ("<b>14</b><br><span>.6 °C</span>", "14.6 °C"),
        ("Room 1<br>.25 kg", "Room 1 .25 kg"),
        ("12<span>.</span>\n99", "12.99"),
        ("12, <b>99 €</b>", "12,99 €"),
        ("12,\n99 €", "12,99 €"),
        ("12, <b>99</b> <span>€</span>", "12,99 €"),
        ("<td>12,</td><td>99 €</td>", "12, 99 €"),
        ("£12 <span>.99</span>", "£12.99"),
        ("£12. 99", "£12.99"),
        ("From £12 <span>.99</span>", "From £12.99"),
        ("Now £12 <span>.99 each</span>", "Now £12.99 each"),
        ("Dec 29,<span> 2026</span>", "Dec 29, 2026"),
        ("21, <i>22</i>", "21, 22"),
        ("<span hidden>old</span>12", "12"),
        *[
            (f"<{t}>Room 1.</{t}><{t}>21 °C</{t}>", "Room 1. 21 °C")
            for t in ("p", "li", "td", "div")
        ],
        ("Room 1.<br>21 °C", "Room 1. 21 °C"),
    ],
)
def test_legacy_and_structural_boundaries(html, expected):
    page = f"<section>{html}</section>"
    assert preview_html_selector(page, "section")["text"] == expected
    assert find_html_text_matches(page, expected)
    row = Entity("x", "X", selector="section")
    assert extract_html_entities(page, [row]).values["x"] == expected


def test_visibility_priority_and_explicit_inclusion():
    page = "<div hidden><b>15.2</b></div><b>15.2</b>"
    assert [m.hidden for m in find_html_text_matches(page, "15.2")] == [False, True]
    row = Entity(
        "x",
        "X",
        selector="b",
        operation="average",
        include_hidden=True,
        value_type="number",
        decimals=0,
    )
    assert Entity.from_dict(row.as_dict()) == row
    value = extract_html_entities(page, [row]).values["x"]
    assert value == 15 and type(value) is int
    row.operation = "count"
    assert extract_html_entities(page, [row]).values["x"] == 2


@pytest.mark.parametrize("zone", ["CEST", "JST", "-0000", "+0000", "GMT", ""])
def test_rss_zone_is_not_silently_discarded(zone):
    row = Entity("x", "X", value_type="timestamp")
    local = ZoneInfo("America/New_York")
    raw = "29 Dec 2026 12:00 " + zone
    if zone in ("CEST", "JST"):
        with pytest.raises(ValueError):
            convert_value(raw, row, local)
    else:
        assert convert_value(raw, row, local) == datetime(
            2026, 12, 29, 12, tzinfo=UTC if zone else local
        )


def test_hidden_results_cannot_exhaust_the_visible_result_budget():
    page = "<span hidden>Match</span>" * 60 + "<b>Match</b>"
    results = find_html_text_matches(page, "Match")
    assert len(results) == 50
    assert results[0].tag == "b" and not results[0].hidden
    assert all(m.hidden for m in results[1:])


def test_separated_date_and_stock_count_keep_their_types():
    html = "<time>Dec 29<span>, </span>2026</time><b>£4<span>, </span>8 left</b>"
    rows = [
        Entity("date", "Date", selector="time", value_type="date"),
        Entity("price", "Price", selector="b", number_index=0, unit="GBP", value_type="number"),
        Entity("stock", "Stock", selector="b", number_index=1, value_type="number"),
    ]
    assert extract_html_entities(html, rows).values == {
        "date": date(2026, 12, 29),
        "price": 4,
        "stock": 8,
    }


@pytest.mark.parametrize("custom", [False, True])
@pytest.mark.parametrize(
    "phrase",
    ["Not fully open", "No longer open", "Not completely closed", "Not normally available"],
)
def test_negated_phrases_need_explicit_mappings(phrase, custom):
    row = Entity(
        "x",
        "X",
        value_type="binary",
        word_match="contains",
        custom_words_only=custom,
        on_words=["open", "available"],
        off_words=["closed"],
    )
    with pytest.raises(ValueError):
        convert_value(phrase, row)
    assert convert_value("Fully open", row) is True
    assert convert_value("Normally available", row) is True
    row.off_words.append(phrase)
    assert convert_value("Status: " + phrase, row) is False


@pytest.mark.parametrize("gap", ["", " ", "\n", "\t", "&nbsp;"])
@pytest.mark.parametrize(
    ("pieces", "unit", "fmt", "index", "expected"),
    [
        (["14", ".6 °C"], "°C", "auto", None, 14.6),
        (["14", ",6 °C"], "°C", "auto", None, 14.6),
        (["4", ".5 %"], "%", "auto", None, 4.5),
        (["-£5", ".99"], "GBP", "auto", None, -5.99),
        (["£1", ",049", ".99"], "GBP", "decimal_dot", None, 1049.99),
        (["€1", ".049", ",99"], "EUR", "decimal_comma", None, 1049.99),
        (["Price: £12", ".99"], "GBP", "auto", 0, 12.99),
        (["Was £18, now £12", ".99 each"], "GBP", "auto", 1, 12.99),
        (["+9", ".123 kWh"], "kWh", "decimal_dot", None, 9.123),
        (["−0", ".0001"], None, "auto", None, -0.0001),
        (["2", ",345"], None, "decimal_dot", None, 2345),
    ],
)
def test_split_readings_from_search_to_saved_poll(pieces, unit, fmt, index, expected, gap):
    raw = "".join(pieces)
    html = (
        '<section id="reading">'
        + gap.join(f"<span><b>{p}</b></span>" for p in pieces)
        + "</section>"
    )
    (match,) = find_html_text_matches(html, raw)
    assert match.text == raw
    preview = preview_html_selector(html, match.selector, match.index)
    assert preview["text"] == raw
    row = Entity(
        "x",
        "X",
        selector=match.selector,
        index=match.index,
        expected_match_count=preview["match_count"],
        value_type="number",
        unit=unit,
        number_index=index,
        number_format=fmt,
    )
    assert convert_value(preview["text"], row) == expected
    saved = Entity.from_dict(row.as_dict())
    assert extract_html_entities(html, [saved]).values == {"x": expected}
