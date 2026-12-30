"""Data models used by Web Data Assistant."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .const import (
    CONF_ATTRIBUTE,
    CONF_ATTRIBUTES,
    CONF_DEVICE_CLASS,
    CONF_INDEX,
    CONF_LONG_TEXT_POLICY,
    CONF_PATH,
    CONF_SELECTOR,
    CONF_STATE_CLASS,
    CONF_UNIT,
    CONF_VALUE_TYPE,
    VALUE_NUMBER,
    VALUE_TEXT,
)


@dataclass(slots=True)
class WebDataEntityConfig:
    """Configuration for one Home Assistant entity backed by a web source."""

    key: str
    name: str
    path: str | None = None
    attributes: dict[str, str] = field(default_factory=dict)
    selector: str | None = None
    index: int = 0
    attribute: str | None = None
    unit: str | None = None
    device_class: str | None = None
    state_class: str | None = None
    value_type: str = VALUE_TEXT
    long_text_policy: str | None = None
    expected_match_count: int | None = None
    number_index: int | None = None
    pence: bool = False
    decimals: int | None = None
    word_match: str = "exact"
    custom_words_only: bool = False
    repeated_hour: str = "first"
    number_format: str = "auto"
    on_words: list[str] = field(default_factory=list)
    off_words: list[str] = field(default_factory=list)
    date_format: str = "iso"
    time_format: str = "auto"
    optional_attributes: list[str] = field(default_factory=list)
    include_hidden: bool = False
    operation: str | None = None
    filter_path: str | None = None
    filter_value: str | None = None
    item_path: str | None = None
    embedded_path: str | None = None

    @property
    def platform(self) -> str:
        """Return the HA platform used by this entity."""
        return "binary_sensor" if self.value_type == "binary" else "sensor"

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "WebDataEntityConfig":
        """Create an entity config from stored config-entry data."""
        kind = data.get(CONF_VALUE_TYPE, VALUE_TEXT)
        # Some old definitions carry only numeric metadata. Give the panel and
        # runtime the same interpretation without rewriting the saved entry.
        if kind == VALUE_TEXT and data.get(CONF_DEVICE_CLASS) == "temperature":
            kind = VALUE_NUMBER
        return cls(
            key=str(data["key"]),
            name=str(data["name"]),
            path=data.get(CONF_PATH),
            attributes={
                str(name): str(path) for name, path in dict(data.get(CONF_ATTRIBUTES, {})).items()
            },
            selector=data.get(CONF_SELECTOR),
            index=int(data.get(CONF_INDEX, 0)),
            attribute=data.get(CONF_ATTRIBUTE),
            unit=data[CONF_UNIT].replace("µ", "μ") if data.get(CONF_UNIT) else None,
            device_class=data.get(CONF_DEVICE_CLASS),
            state_class=data.get(CONF_STATE_CLASS),
            value_type=kind,
            long_text_policy=data.get(CONF_LONG_TEXT_POLICY),
            expected_match_count=data.get("expected_match_count"),
            number_index=data.get("number_index"),
            pence=data.get("pence", False),
            decimals=data.get("decimals"),
            word_match=data.get("word_match", "exact"),
            custom_words_only=data.get("custom_words_only", False),
            repeated_hour=data.get("repeated_hour", "first"),
            number_format=data.get("number_format", "auto"),
            on_words=list(data.get("on_words", [])),
            off_words=list(data.get("off_words", [])),
            date_format=data.get("date_format", "iso"),
            time_format=data.get("time_format", "auto"),
            optional_attributes=list(data.get("optional_attributes", [])),
            include_hidden=data.get("include_hidden", False),
            operation=data.get("operation"),
            filter_path=data.get("filter_path"),
            filter_value=data.get("filter_value"),
            item_path=data.get("item_path"),
            embedded_path=data.get("embedded_path"),
        )

    def as_dict(self) -> dict[str, Any]:
        """Return a JSON-serialisable representation for config-entry storage."""
        data: dict[str, Any] = {
            "key": self.key,
            "name": self.name,
            CONF_VALUE_TYPE: self.value_type,
        }
        if self.path is not None:
            data[CONF_PATH] = self.path
        if self.attributes:
            data[CONF_ATTRIBUTES] = dict(self.attributes)
        if self.selector is not None:
            data[CONF_SELECTOR] = self.selector
            data[CONF_INDEX] = self.index
        if self.include_hidden:
            data["include_hidden"] = True
        if self.attribute:
            data[CONF_ATTRIBUTE] = self.attribute
        if self.unit:
            data[CONF_UNIT] = self.unit
        if self.device_class:
            data[CONF_DEVICE_CLASS] = self.device_class
        if self.state_class:
            data[CONF_STATE_CLASS] = self.state_class
        if self.long_text_policy:
            data[CONF_LONG_TEXT_POLICY] = self.long_text_policy
        if self.expected_match_count is not None:
            data["expected_match_count"] = self.expected_match_count
        if self.number_index is not None:
            data["number_index"] = self.number_index
        if self.pence:
            data["pence"] = self.pence
        if self.decimals is not None:
            data["decimals"] = self.decimals
        if self.custom_words_only:
            data["custom_words_only"] = True
        if self.word_match != "exact":
            data["word_match"] = self.word_match
        if self.repeated_hour != "first":
            data["repeated_hour"] = self.repeated_hour
        if self.number_format != "auto":
            data["number_format"] = self.number_format
        if self.on_words:
            data["on_words"] = list(self.on_words)
        if self.off_words:
            data["off_words"] = list(self.off_words)
        if self.date_format != "iso":
            data["date_format"] = self.date_format
        if self.time_format != "auto":
            data["time_format"] = self.time_format
        if self.optional_attributes:
            data["optional_attributes"] = list(self.optional_attributes)
        for key in ("operation", "filter_path", "filter_value", "item_path", "embedded_path"):
            if (value := getattr(self, key)) is not None:
                data[key] = value
        return data


@dataclass(slots=True)
class FetchResponse:
    """HTTP response captured from a configured source."""

    status: int
    content_type: str
    text: str
    json_data: Any | None = None
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False


@dataclass(slots=True)
class ExtractionResult:
    """Result of extracting all configured entities from one source refresh."""

    values: dict[str, Any] = field(default_factory=dict)
    attributes: dict[str, dict[str, Any]] = field(default_factory=dict)
    extraction_errors: dict[str, str] = field(default_factory=dict)
    error_codes: dict[str, str] = field(default_factory=dict)
    number_formats: dict[str, str] = field(default_factory=dict, compare=False)


@dataclass(slots=True)
class JsonCandidate:
    """One selectable scalar value discovered in a JSON document."""

    path: str
    value: Any
    display_path: str
    preview: str


@dataclass(slots=True)
class HtmlMatch:
    """One HTML element matching text entered by the user."""

    selector: str
    index: int
    text: str
    context: str
    tag: str
    candidates: list[dict[str, Any]] = field(default_factory=list)
    hidden: bool = False
