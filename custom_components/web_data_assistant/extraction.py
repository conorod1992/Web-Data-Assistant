"""Discovery and extraction helpers for Web Data Assistant."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from datetime import tzinfo
from math import fsum
from typing import Any

import soupsieve
from bs4 import BeautifulSoup, NavigableString, Tag

from .const import MAX_HTML_MATCHES, MAX_JSON_DISCOVERY_VALUES, MAX_PREVIEW_LENGTH
from .json_data import load_json
from .models import (
    ExtractionResult,
    HtmlMatch,
    JsonCandidate,
    WebDataEntityConfig,
)
from .selector_candidates import SelectorGenerator
from .values import (
    attribute_names,
    convert_value,
    number_format,
    numeric_sample,
    parse_number,
    read_number,
    round_reading,
)

_TEXT_BREAKS = {
    "br",
    "header",
    "main",
    "footer",
    "nav",
    "aside",
    "figure",
    "figcaption",
    "address",
    "blockquote",
    "form",
    "ul",
    "ol",
    "table",
    "div",
    "dl",
    "dt",
    "dd",
    "p",
    "li",
    "section",
    "article",
    "tr",
    "td",
    "th",
    "hr",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
}
_NON_VISIBLE_TEXT_TAGS = {"head", "script", "style", "template", "noscript"}


def _preview(value: Any, limit: int = MAX_PREVIEW_LENGTH) -> str:
    """Return a compact human-readable value preview."""
    text = "Unknown" if value is None else str(value).replace("\n", " ").strip()
    text = " ".join(text.split())
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def _escape_pointer_part(part: str) -> str:
    """Escape one RFC 6901 JSON Pointer path component."""
    return part.replace("~", "~0").replace("/", "~1")


def _unescape_pointer_part(part: str) -> str:
    """Unescape one RFC 6901 JSON Pointer path component."""
    return part.replace("~1", "/").replace("~0", "~")


def _iter_json_scalars(data: Any) -> Iterator[JsonCandidate]:
    """Yield every scalar value in a JSON document without applying a UI cap."""

    # Iterate lazily so previewing a large array uses only one frame per level
    # and does not have to build every pointer before the 250-value cutoff.
    stack = [iter([(data, "", "")])]

    def children(value: Any, pointer: str, display: str):
        if isinstance(value, dict):
            for key, child in value.items():
                part = _escape_pointer_part(str(key))
                yield child, f"{pointer}/{part}", f"{display}.{key}" if display else str(key)
        else:
            for index, child in enumerate(value):
                yield child, f"{pointer}/{index}", f"{display}[{index}]"

    while stack:
        frame = next(stack[-1], None)
        if frame is None:
            stack.pop()
            continue
        value, pointer, display = frame
        if isinstance(value, (list, dict)):
            stack.append(children(value, pointer, display))
        else:
            yield JsonCandidate(
                path=pointer, value=value, display_path=display or "(root)", preview=_preview(value)
            )


def discover_json_candidates(data: Any) -> tuple[list[JsonCandidate], bool]:
    """Return capped JSON candidates plus whether additional values were omitted."""
    candidates: list[JsonCandidate] = []
    iterator = _iter_json_scalars(data)
    truncated = False
    for candidate in iterator:
        if len(candidates) == MAX_JSON_DISCOVERY_VALUES:
            truncated = True
            break
        if len(candidate.path) > 2000 or candidate.path.count("/") > 100:
            truncated = True
            continue
        candidates.append(candidate)
    return candidates, truncated


def iter_json_candidates(data: Any) -> Iterator[JsonCandidate]:
    """Yield capped scalar values in a JSON response with stable JSON Pointer paths."""
    candidates, _ = discover_json_candidates(data)
    yield from candidates


def resolve_json_pointer(data: Any, pointer: str) -> Any:
    """Resolve a stored RFC 6901 JSON Pointer against a response."""
    if pointer == "":
        return data
    if not pointer.startswith("/"):
        raise ValueError("JSON pointer must be empty or start with '/'")

    current = data
    for raw_part in pointer[1:].split("/"):
        part = _unescape_pointer_part(raw_part)
        if isinstance(current, list):
            try:
                if not re.fullmatch(r"0|[1-9][0-9]*", part):
                    raise ValueError
                current = current[int(part)]
            except (ValueError, IndexError) as err:
                raise KeyError(f"Array item {part!r} was not found") from err
        elif isinstance(current, dict):
            if part not in current:
                raise KeyError(f"Object key {part!r} was not found")
            current = current[part]
        else:
            raise KeyError(f"Cannot descend through scalar value at {part!r}")
    return current


def _normalise_text(value: str) -> str:
    """Normalise rendered-ish HTML text for matching."""
    return " ".join(value.split()).strip()


_HIDDEN_STYLE = re.compile(
    r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)", re.I
)


def _concealed(tag: Tag) -> bool:
    return tag.has_attr("hidden") or bool(_HIDDEN_STYLE.search(tag.get("style", "")))


def _hidden(tag: Tag) -> bool:
    return tag.name in _NON_VISIBLE_TEXT_TAGS or _concealed(tag)


def _visible_targets(matches: list[Tag]) -> list[Tag]:
    """Respect hidden ancestors without excluding explicit selectors like head > title."""
    visible = []
    # Soup tags compare by content. Cache by identity so identical siblings
    # inside different containers cannot inherit each other's visibility.
    cache: dict[int, bool] = {}
    for tag in matches:
        node = tag
        trail = []
        while node is not None and id(node) not in cache:
            trail.append(id(node))
            if _concealed(node) or node.name == "template":
                break
            node = node.parent
        hidden = node is not None and cache.get(id(node), True)
        for key in trail:
            cache[key] = hidden
        if not hidden:
            visible.append(tag)
    return visible


class _Boundary:
    """A structural break between text runs, distinct from formatting whitespace."""


_BREAK = _Boundary()
_LINE = _Boundary()
# Preserve the kind and direction of structural boundaries. Price fragments
# may occupy sibling blocks, but must never jump over a row or list.
_EDGES = {name: (_Boundary(), _Boundary()) for name in ("div", "p", "li", "td", "th")}
_DEFAULT_EDGES = (_BREAK, _BREAK)
_ENDS = {end: start for start, end in _EDGES.values()}
_DIV, _DIV_END = _EDGES["div"]
_WHOLE_PRICE = re.compile(r"[+−-]?\s*[£€$¥₹]\s*[+−-]?\s*\d+(?:[.,]\d{3})*")
_FRACTION = re.compile(r"[.,]\d{2}")
_CONTINUATION = re.compile(r"[.,]\d")
_LINE_NUMBER = re.compile(r"[+−-]?\d+(?:[.,]\d{3})*")


def _inline_text(parts: list[str]) -> str:
    """Only close a gap before a decimal or grouping mark attached to digits."""
    joined = []
    previous = None
    for part in parts:
        right = part.lstrip()
        if right:
            if previous is not None and _CONTINUATION.match(right):
                left = joined[previous].rstrip()
                if left[-1].isdigit():
                    joined[previous:] = [left]
                    part = right
            previous = len(joined)
        joined.append(part)
    text = _normalise_text("".join(joined))
    # A standalone decimal dot with the fractional digits in the next node
    # (12<span>.</span> followed by a newline and 99) is also unambiguous.
    if "." in parts and re.fullmatch(r"\d+ ?\. ?\d{2}", text):
        return text.replace(" ", "")
    # Never join a sentence or a quantity such as '£4, 8 left'.
    text = re.sub(
        r"^((?:(?:Now|From) )?[£€$¥₹] ?\d[\d.,]*) ?([.,]) ?(\d{2})( each| inc VAT)?$",
        r"\1\2\3\4",
        text,
        flags=re.I,
    )
    return re.sub(r"^(\d[\d.]*) ?([.,]) ?(\d{2} ?[£€$¥₹])$", r"\1\2\3", text)


def _joined_text(chunks: list[str | _Boundary]) -> str:
    """Process inline runs first. Preserve hard boundaries between unrelated items."""
    parts = []
    runs = []
    boundaries = []
    for chunk in chunks:
        if isinstance(chunk, str):
            parts.append(chunk)
        else:
            runs.append(_inline_text(parts))
            boundaries.append(chunk)
            parts = []
    runs.append(_inline_text(parts))
    # A line break can split a measurement. Across blocks, require a
    # currency and a fraction alone. Keep unrelated cells and rows apart.
    for i, boundary in enumerate(boundaries):
        start = i
        if boundary is _LINE:
            if _LINE_NUMBER.fullmatch(runs[i]) and _CONTINUATION.match(runs[i + 1]):
                runs[i] += runs[i + 1]
                runs[i + 1] = ""
                continue
        elif i and not runs[i] and _ENDS.get(boundaries[i - 1]) is boundary:
            start = i - 1
        elif boundary is not _DIV and boundary is not _DIV_END:
            continue
        if _WHOLE_PRICE.fullmatch(runs[start]) and _FRACTION.fullmatch(runs[i + 1]):
            runs[start] += runs[i + 1]
            runs[i + 1] = ""
    return " ".join(filter(None, runs))


_UNIT_SPACE = re.compile(r"(?<=\d) (?=[°%μµa-z])|(?<=[£€$₹]) (?=\d)")


def _search_text(text: str) -> str:
    """Relax spacing at unit boundaries for lookup only, never for stored values."""
    return _UNIT_SPACE.sub("", _normalise_text(text).casefold())


def _visible_text(tag: Tag) -> str:
    """Keep inline fragments together, adding spaces only at actual boundaries."""
    chunks = []
    pending = list(reversed(tag.contents))
    while pending:
        child = pending.pop()
        if isinstance(child, _Boundary):
            chunks.append(child)
        elif isinstance(child, Tag):
            if _hidden(child):
                continue
            if child.name == "br":
                chunks.append(_LINE)
            elif child.name in _TEXT_BREAKS:
                start, end = _EDGES.get(child.name, _DEFAULT_EDGES)
                chunks.append(start)
                pending.append(end)
            pending.extend(reversed(child.contents))
        elif type(child) is NavigableString:
            chunks.append(str(child))
    return _joined_text(chunks)


def _smallest_text_matches(soup: BeautifulSoup, search_text: str) -> list[Tag]:
    """Keep hidden hits separate so they cannot suppress or displace visible ones."""
    needle = _search_text(search_text)
    matches: list[Tag] = []
    hidden_matches: list[Tag] = []
    # Each frame contains visible text chunks and a flag for a matched child.
    stack = [(soup, iter(soup.children), [], False, False)]
    while stack and len(matches) < MAX_HTML_MATCHES:
        tag, children, chunks, matched, hidden = stack[-1]
        child = next(children, None)
        if isinstance(child, Tag):
            if child.name not in _NON_VISIBLE_TEXT_TAGS:
                stack.append((child, iter(child.children), [], False, hidden or _concealed(child)))
        elif child is None:
            stack.pop()
            if not stack:
                break
            if not matched and chunks:
                spaced = _search_text(" ".join(c for c in chunks if isinstance(c, str)))
                if needle in spaced or (
                    (len(chunks) > 1 or ((" " in spaced) and ("," in spaced or "." in spaced)))
                    and needle in _search_text(_joined_text(chunks))
                ):
                    if not hidden:
                        matches.append(tag)
                    elif len(hidden_matches) < MAX_HTML_MATCHES:
                        hidden_matches.append(tag)
                    matched = True
            if _concealed(tag):
                continue
            parent, siblings, parts, already_matched, parent_hidden = stack[-1]
            if matched:
                stack[-1] = parent, siblings, [], True, parent_hidden
            elif not already_matched:
                if tag.name == "br":
                    parts.append(_LINE)
                elif tag.name in _TEXT_BREAKS:
                    start, end = _EDGES.get(tag.name, _DEFAULT_EDGES)
                    parts.extend([start, *chunks, end])
                else:
                    parts.extend(chunks)
        elif type(child) is NavigableString and not matched and tag is not soup:
            chunks.append(str(child))
    return (matches + hidden_matches)[:MAX_HTML_MATCHES]


def _context_for_tag(tag: Tag) -> str:
    """Build concise surrounding text to help disambiguate matches."""
    current: Tag | None = tag
    for _ in range(3):
        parent = current.parent if current else None
        if not isinstance(parent, Tag):
            break
        if len(parent.contents) > 100:
            break
        text = _visible_text(parent)
        if text and text != _visible_text(tag):
            return _preview(text)
        current = parent
    return _preview(_visible_text(tag))


def find_html_text_matches(html: str, search_text: str) -> list[HtmlMatch]:
    """Find selected nodes and rank locators without using the measured text."""
    if not search_text.strip():
        return []

    soup = BeautifulSoup(html, "html.parser")
    generator = SelectorGenerator(soup, large=len(html) > 250_000)
    matches: list[HtmlMatch] = []
    for tag in _smallest_text_matches(soup, search_text.strip()):
        candidates = generator.candidates(tag)
        recommended = candidates[0]
        matches.append(
            HtmlMatch(
                selector=recommended.selector,
                index=recommended.index,
                text=_preview(_visible_text(tag)),
                context=_context_for_tag(tag),
                hidden=not _visible_targets([tag]),
                tag=tag.name,
                candidates=[candidate.as_dict() for candidate in candidates],
            )
        )
    return matches


def validate_html_selector(selector: str) -> None:
    """Check custom syntax in an executor before doing a network request."""
    try:
        soupsieve.compile(selector)
    except (soupsieve.SelectorSyntaxError, NotImplementedError, RecursionError, ValueError) as err:
        raise ValueError("Invalid CSS selector. Check its syntax.") from err


def _selected_html_tag(
    soup: BeautifulSoup,
    selector: str,
    index: int,
    expected_match_count: int | None = None,
) -> tuple[Tag, int]:
    try:
        matches = soup.select(selector)
    except (soupsieve.SelectorSyntaxError, NotImplementedError, RecursionError, ValueError) as err:
        raise ValueError("Invalid CSS selector. Check its syntax.") from err
    if expected_match_count is not None and len(matches) != expected_match_count:
        raise ValueError(
            f"Selector match count changed: expected {expected_match_count}, found {len(matches)}. "
            "Repair the selection to avoid reading a different element."
        )
    if index < 0 or index >= len(matches):
        raise KeyError(f"Selector returned {len(matches)} elements. Index {index} is unavailable.")
    return matches[index], len(matches)


def _html_tag_value(selected: Tag, attribute: str | None = None) -> str:
    if attribute:
        value = selected.get(attribute)
        if value is None:
            raise KeyError(f"Attribute {attribute!r} was not found on the selected element")
        if isinstance(value, list):
            return " ".join(str(item) for item in value)
        return str(value)
    # An explicit target can itself be hidden. Its hidden children stay excluded.
    return _visible_text(selected)


def preview_html_selector(
    html: str,
    selector: str,
    index: int = 0,
    attribute: str | None = None,
) -> dict[str, Any]:
    """Test a custom locator with the same parser/extraction as runtime polling."""
    soup = BeautifulSoup(html, "html.parser")
    selected, count = _selected_html_tag(soup, selector, index)
    return {
        "selector": selector,
        "index": index,
        "match_count": count,
        "text": _preview(_html_tag_value(selected, attribute)),
        "context": _context_for_tag(selected),
        "tag": selected.name,
    }


def extract_html_value_from_soup(
    soup: BeautifulSoup,
    selector: str,
    index: int = 0,
    attribute: str | None = None,
    expected_match_count: int | None = None,
) -> str:
    """Extract one value, optionally refusing changed selector cardinality."""
    selected, _ = _selected_html_tag(soup, selector, index, expected_match_count)
    return _html_tag_value(selected, attribute)


def extract_html_value(
    html: str,
    selector: str,
    index: int = 0,
    attribute: str | None = None,
) -> str:
    """Extract one value from HTML using a generated or advanced selector."""
    soup = BeautifulSoup(html, "html.parser")
    return extract_html_value_from_soup(soup, selector, index, attribute)


_CALCULATIONS = {
    "min": min,
    "max": max,
    "sum": fsum,
    "average": lambda numbers: fsum(numbers) / len(numbers),
}


def _select(items: list[Any], entity: WebDataEntityConfig) -> Any:
    """Resolve the selected item or operands separately from type conversion."""
    if entity.filter_path is not None:
        filtered = []
        for item in items:
            try:
                field = resolve_json_pointer(item, entity.filter_path)
            except KeyError:
                continue
            if isinstance(field, (dict, list)):
                continue
            actual = json.dumps(field) if field is None or isinstance(field, bool) else str(field)
            if actual == entity.filter_value:
                filtered.append(item)
        items = filtered
    op = entity.operation
    if op == "count":
        return len(items)
    if not items:
        raise ValueError("No matching list items were found.")
    if op == "unique" and len(items) != 1:
        raise ValueError("More than one item matched. Refine the filter.")
    path = entity.item_path or ""
    if op in ("first", "last", "unique"):
        return resolve_json_pointer(items[-1 if op == "last" else 0], path)
    if op not in _CALCULATIONS:
        raise ValueError("Unknown list operation.")
    return [resolve_json_pointer(item, path) for item in items]


def _calculate(items: list[Any], entity: WebDataEntityConfig) -> tuple[Any, str]:
    """Use a consistent format and never turn incomplete data into a partial total."""
    if None in items:
        return None, "auto"
    items = [numeric_sample(item, entity) for item in items]
    fmt = entity.number_format
    if fmt == "auto":
        hints = {number_format(item, entity.unit) for item in items} - {"auto"}
        if len(hints) == 1:
            fmt = hints.pop()
    numbers = [read_number(item, entity, fmt) for item in items]
    return _CALCULATIONS[entity.operation](numbers), fmt


def _json_value(data: Any, entity: WebDataEntityConfig, path: str) -> Any:
    value = resolve_json_pointer(data, path)
    if entity.operation and value is not None:
        if not isinstance(value, list):
            raise ValueError("The selected JSON value must be an array.")
        value = _select(value, entity)
    return value


def _store(
    result: ExtractionResult, entity: WebDataEntityConfig, raw: Any, zone: tzinfo | None
) -> None:
    """Keep extraction errors separate from conversion failures in the editor."""
    fmt = None
    try:
        if raw is not None and entity.operation in _CALCULATIONS:
            raw, fmt = _calculate(raw, entity)
            value = None if raw is None else parse_number(raw)
        else:
            value = convert_value(raw, entity, zone)
        value = round_reading(value, entity.decimals)
    except ValueError as err:
        result.extraction_errors[entity.key] = str(err)
        result.error_codes[entity.key] = "number" if entity.unit else entity.value_type
        return
    result.values[entity.key] = value
    if entity.number_format == "auto" and type(value) in (float, int):
        fmt = fmt or number_format(numeric_sample(raw, entity), entity.unit)
        if fmt != "auto":
            result.number_formats[entity.key] = fmt


def extract_json_entities(
    data: Any, entities: list[WebDataEntityConfig], zone: tzinfo | None = None
) -> ExtractionResult:
    """Isolate required state failures and omit absent optional attributes."""
    result = ExtractionResult()
    for entity in entities:
        try:
            if entity.path is None and not entity.attributes:
                raise ValueError("No JSON state path or attributes are configured")
            value = "Loaded" if entity.path is None else _json_value(data, entity, entity.path)
            attributes = {}
            names = attribute_names(entity)
            for name, path in entity.attributes.items():
                try:
                    attributes[names[name]] = resolve_json_pointer(data, path)
                except KeyError:
                    if name not in entity.optional_attributes:
                        raise
            _store(result, entity, value, zone)
            if attributes and entity.key in result.values:
                result.attributes[entity.key] = attributes
        except (KeyError, TypeError, ValueError, OverflowError, RecursionError) as err:
            result.error_codes[entity.key] = "missing_reading"
            result.extraction_errors[entity.key] = (
                str(err.args[0]) if isinstance(err, KeyError) else str(err)
            )
    return result


def _page_value(soup: BeautifulSoup, entity: WebDataEntityConfig) -> Any:
    if entity.selector is None:
        raise ValueError("No HTML selector is configured")
    if entity.operation and entity.embedded_path is None:
        validate_html_selector(entity.selector)
        matches = soup.select(entity.selector)
        if matches and not entity.attribute and not entity.include_hidden:
            matches = _visible_targets(matches)
            if not matches:
                raise ValueError(
                    "All matches are hidden. Check the page or enable Include hidden matches."
                )
        if entity.operation == "count":
            return len(matches)
        if entity.operation in ("first", "last") and matches:
            matches = [matches[-1 if entity.operation == "last" else 0]]
        values = [
            _html_tag_value(tag, entity.attribute) if entity.attribute else _visible_text(tag)
            for tag in matches
        ]
        return _select(values, entity)

    selected, _ = _selected_html_tag(
        soup, entity.selector, entity.index, entity.expected_match_count
    )
    if entity.embedded_path is not None:
        try:
            data = load_json(str(selected.string or ""))
        except (ValueError, RecursionError) as err:
            raise ValueError("This element does not contain valid JSON.") from err
        return _json_value(data, entity, entity.embedded_path)
    return _html_tag_value(selected, entity.attribute)


def extract_html_entities(
    html: str,
    entities: list[WebDataEntityConfig],
    zone: tzinfo | None = None,
) -> ExtractionResult:
    """Parse HTML once and extract all configured values from the document."""
    soup = BeautifulSoup(html, "html.parser")
    result = ExtractionResult()
    for entity in entities:
        try:
            _store(result, entity, _page_value(soup, entity), zone)
        except (KeyError, TypeError, ValueError, OverflowError, RecursionError) as err:
            result.error_codes[entity.key] = "missing_reading"
            result.extraction_errors[entity.key] = (
                str(err.args[0]) if isinstance(err, KeyError) else str(err)
            )
    return result


def discover_page_data(html: str) -> list[dict[str, Any]]:
    """Offer static data without executing page scripts or returning markup."""
    soup = BeautifulSoup(html, "html.parser")
    options = []
    for selector, attr in (
        ('script[type="application/ld+json"]', None),
        ('script[type="application/json"]', None),
        ("meta[content]", "content"),
        ('input[value]:not([type="password"]):not([type="hidden"])', "value"),
        ("a[href]", "href"),
        ("img[src]", "src"),
        ("time[datetime]", "datetime"),
    ):
        nodes = soup.select(selector)
        for index, tag in enumerate(nodes[:50]):
            source = {
                "selector": selector,
                "index": index,
                "match_count": len(nodes),
                "tag": tag.name,
            }
            if attr:
                label = (
                    tag.get("property")
                    or tag.get("name")
                    or tag.get("alt")
                    or _context_for_tag(tag)
                )
                options.append(
                    {
                        **source,
                        "attribute": attr,
                        "text": _preview(_html_tag_value(tag, attr)),
                        "context": _preview(f"{tag.name} · {attr} · {label}"),
                    }
                )
            else:
                try:
                    document = load_json(str(tag.string or ""))
                    candidates, _ = discover_json_candidates(document)
                except (ValueError, RecursionError):
                    continue
                for candidate in candidates[:100]:
                    options.append(
                        {
                            **source,
                            "embedded_path": candidate.path,
                            "text": candidate.preview,
                            "context": f"{tag.get('type')} · {candidate.display_path}",
                            "value_type": type(candidate.value).__name__,
                        }
                    )
                if len(options) >= 300:
                    break
    return options
