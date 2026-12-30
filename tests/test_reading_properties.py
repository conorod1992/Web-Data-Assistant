"""Round-trip properties for numbers and text split across HTML nodes."""

import gc
from html import escape

import pytest
from hypothesis import example, given, settings
from hypothesis import strategies as st

from custom_components.web_data_assistant.extraction import extract_html_value
from custom_components.web_data_assistant.values import number_format, parse_number


@pytest.fixture(scope="module", autouse=True)
def _check_random_lifetimes(garbage_collection):
    """Let Hypothesis see the strong references to its random generator.

    HA's module fixture freezes tracked objects, hiding those references from
    gc.get_referrers. Restore HA's collection policy after these two tests.
    """
    gc.unfreeze()
    try:
        yield
    finally:
        gc.collect()
        gc.freeze()


@given(st.integers(min_value=-(10**11), max_value=10**11), st.booleans())
def test_formatted_cents_roundtrip(cents, comma):
    formatted = f"{cents / 100:,.2f}"
    if comma:
        formatted = formatted.translate(str.maketrans(",.", ".,"))
    text = "€" + formatted + "/kWh"
    assert number_format(text, "EUR/kWh") == ("decimal_comma" if comma else "decimal_dot")
    assert parse_number(text, "EUR/kWh") == cents / 100


@given(st.text(alphabet="aÀzß<>_&'0123456789,.-/! \t\n£°", min_size=1, max_size=200))
@example("0. 0")
@example("0 .")
@example("14 .6")
@example("1 ,049")
@example("Dec 29, 2026")
@example("£4, 8 left")
@settings(deadline=None)
def test_markup_preserves_punctuation_and_word_boundaries(text):
    # Inline markup can split a word or number anywhere.
    mid = len(text) // 2
    html = f"<p>{escape(text[:mid])}<span>{escape(text[mid:])}</span></p>"
    # The only intentional gap removal here is before a punctuation mark
    # directly attached to fractional or grouped digits in the second node.
    left, right = text[:mid].rstrip(), text[mid:].lstrip()
    if left[-1:].isdigit() and len(right) >= 2 and right[0] in ".," and right[1].isdigit():
        text = left + right
    assert extract_html_value(html, "p") == extract_html_value(f"<p>{escape(text)}</p>", "p")
    assert extract_html_value(html.replace("<p>", "<p>Note: "), "p") == " ".join(
        ("Note: " + text).split()
    )


@given(
    st.integers(1, 99999),
    st.integers(0, 99),
    st.sampled_from(["£", "€", "$", "¥", "₹"]),
    st.sampled_from([".", ","]),
    st.sampled_from(["span", "b", "i"]),
    st.booleans(),
)
@settings(deadline=None)
def test_split_price_and_hidden_siblings(whole, cents, symbol, mark, tag, hidden):
    price = f"{symbol}{whole}{mark}{cents:02}"
    html = f"<p>{symbol}{whole}<{tag}>{mark}</{tag}>\n{cents:02}"
    if hidden:
        html += "<s hidden>999</s>"
    assert extract_html_value(html + "</p>", "p") == price
