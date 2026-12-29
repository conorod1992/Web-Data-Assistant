"""Limits, malformed documents, fallback selectors and inert previews."""

import json
from unittest.mock import patch

import pytest
from bs4 import BeautifulSoup

from custom_components.web_data_assistant.const import MAX_HTML_MATCHES
from custom_components.web_data_assistant.extraction import (
    discover_json_candidates,
    discover_page_data,
    extract_html_entities,
    extract_html_value,
    extract_json_entities,
    find_html_text_matches,
    iter_json_candidates,
    resolve_json_pointer,
)
from custom_components.web_data_assistant.models import WebDataEntityConfig
from custom_components.web_data_assistant.preview import build_html_preview
from custom_components.web_data_assistant.selector_candidates import SelectorGenerator


def test_discovery_skips_oversize_and_deep_pointers_without_losing_siblings():
    deep = ["unreachable"]
    for _ in range(100):
        deep = [deep]
    data = {"x" * 2000: "oversize", "deep": deep, "a/b~": [1]}
    values, truncated = discover_json_candidates(data)
    assert truncated and list(iter_json_candidates(data)) == values
    assert [(item.path, item.value) for item in values] == [("/a~1b~0/0", 1)]
    assert resolve_json_pointer(data, values[0].path) == 1


@pytest.mark.parametrize("pointer", ["/01", "/-1", "/2", "/0/child", "/+1", "/-"])
def test_pointer_rejects_noncanonical_indexes_and_scalars(pointer):
    with pytest.raises(KeyError):
        resolve_json_pointer([1], pointer)
    with pytest.raises(ValueError, match="pointer"):
        resolve_json_pointer([1], pointer[1:])


def test_partial_results_when_a_stored_list_or_selector_breaks():
    data = {
        "numbers": [1, 2],
        "list": [{"loc": []}, {"loc": "Dublin"}, {"loc": {"name": "Dublin"}}],
        "n": 5,
    }
    result = extract_json_entities(
        data,
        [
            WebDataEntityConfig(
                "count",
                "Count",
                path="/list",
                filter_path="/loc",
                filter_value="Dublin",
                operation="count",
                value_type="number",
            ),
            WebDataEntityConfig("wrong", "Wrong", path="/n", operation="first"),
            WebDataEntityConfig("unknown", "Unknown", path="/numbers", operation="median"),
            WebDataEntityConfig("empty", "Empty"),
        ],
    )
    assert result.values == {"count": 1}
    assert "must be an array" in result.extraction_errors["wrong"]
    assert "Unknown list operation" in result.extraction_errors["unknown"]
    assert "No JSON state path" in result.extraction_errors["empty"]
    page = extract_html_entities(
        "<p>Live</p>",
        [
            WebDataEntityConfig("good", "Good", selector="p"),
            WebDataEntityConfig("old", "Old"),
            WebDataEntityConfig("attr", "Attribute", selector="p", attribute="data-absent"),
        ],
    )
    assert page.values == {"good": "Live"}
    assert "No HTML selector" in page.extraction_errors["old"]
    assert "data-absent" in page.extraction_errors["attr"]


def test_html_text_excludes_scripts_styles_and_comments():
    html = (
        '<div class="price total">£12<script>ignore</script><!-- note -->'
        "<span>.99</span><style>p {font:1em}</style></div>"
    )
    assert extract_html_value(html, ".total") == "£12.99"
    assert extract_html_value(html, "div", attribute="class") == "price total"
    with pytest.raises(ValueError, match="Invalid CSS"):
        extract_html_value(html, "[incomplete")
    assert find_html_text_matches(html, " \n ") == []
    assert find_html_text_matches(html, "ignore") == []


def test_bounded_text_matches_use_local_context():
    html = "<main>" + "<span>Available</span>" * 105 + "</main>"
    matches = find_html_text_matches(html, "Available")
    assert len(matches) == MAX_HTML_MATCHES
    assert matches[-1].context == "Available"
    nested = "<section><article><div><p>Stock</p></div></article></section>"
    assert find_html_text_matches(nested, "stock")[0].context == "Stock"


def test_repeated_embedded_blocks_stop_discovery_at_the_budget():
    script = f'<script type="application/json">{json.dumps(list(range(101)))}</script>'
    options = discover_page_data(script * 5)
    assert len(options) == 300
    assert options[-1]["index"] == 2 and options[-1]["embedded_path"] == "/99"


@pytest.mark.parametrize("wrap", [True, False])
def test_preview_builds_private_head_and_filters_resources(wrap):
    html = (
        '<meta charset="utf-8"><meta name="Referrer" content="unsafe-url"><link rel="icon" href="icon.jpg">'
        '<link rel="stylesheet" href="file:///theme.css"><link rel="stylesheet">'
        '<p id="123" class="not:css">Hello</p><img src="file:///local.png">'
    )
    if wrap:
        html = f"<html><body>{html}</body></html>"
    clean, elements = build_html_preview(html, "https://example.test/secret?key=private")
    page = BeautifulSoup(clean, "html.parser")
    assert page.head.base["href"] == "https://example.test/"
    assert page.head.find("meta", attrs={"name": "referrer"})["content"] == "no-referrer"
    assert "secret" not in clean and "unsafe-url" not in clean
    assert not page.select("link[href],img[src]")
    assert elements[page.p["data-wda-preview-id"]].as_dict() == {
        "selector": "p",
        "index": 0,
        "tag": "p",
        "text": "Hello",
    }


def test_selector_fallbacks_ignore_values_and_detached_elements():
    soup = BeautifulSoup(
        '<section id="items"><p aria-label="Price 99">Live</p></section>', "html.parser"
    )
    soup.p["class"] = "price amount"
    generator = SelectorGenerator(soup)
    choices = generator.candidates(soup.p)
    assert all("99" not in item.selector for item in choices)
    # Third-party selector parsers can reject a segment. Preserve tag fallback.
    with patch.object(soup, "select", side_effect=ValueError("unsupported")):
        options = SelectorGenerator(soup).candidates(soup.p)
        assert [item.selector for item in options] == ["p"]
    detached = soup.p.extract()
    with pytest.raises(ValueError, match="Unable to generate"):
        SelectorGenerator(soup).candidates(detached)


def test_large_page_reuses_anchored_queries_and_obeys_evaluation_limit():
    html = "".join(f'<div id="section{i}" class="a b c d">' for i in range(8))
    html += '<p id="price" class="value amount price">9</p>' + "</div>" * 8
    soup = BeautifulSoup(html, "html.parser")
    generator = SelectorGenerator(soup, large=True)
    first = generator.candidates(soup.p)
    assert first and first == generator.candidates(soup.p)
    for candidate in first:
        assert soup.select(candidate.selector)[candidate.index] is soup.p


def test_missing_sibling_information_cannot_produce_a_positional_selector():
    """Do not guess a position when the parser cannot locate the target among siblings."""
    soup = BeautifulSoup('<section id="main"><p>Old</p><p>Live</p></section>', "html.parser")
    target = soup.find_all("p")[1]
    with patch.object(soup.section, "find_all", return_value=[soup.p]):
        choices = SelectorGenerator(soup).candidates(target)
    assert choices and all(item.strategy != "position" for item in choices)
    assert all(soup.select(item.selector)[item.index] is target for item in choices)
