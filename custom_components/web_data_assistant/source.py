"""Source schemas, conversion checks and sample validation shared by panel actions."""

from __future__ import annotations

import re
from dataclasses import replace
from typing import Any

import voluptuous as vol
from homeassistant.components.binary_sensor import BinarySensorDeviceClass
from homeassistant.components.sensor import SensorStateClass
from homeassistant.components.sensor.const import (
    DEVICE_CLASS_STATE_CLASSES,
    DEVICE_CLASS_UNITS,
)
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .client import WebDataClient, request_headers_for
from .const import (
    BODY_FORMATS,
    CONF_ATTRIBUTE,
    CONF_ATTRIBUTES,
    CONF_DEVICE_CLASS,
    CONF_ENTITIES,
    CONF_FAILURE_MODE,
    CONF_HEADERS,
    CONF_INDEX,
    CONF_LONG_TEXT_POLICY,
    CONF_MAX_STALE_MINUTES,
    CONF_METHOD,
    CONF_PATH,
    CONF_PAYLOAD,
    CONF_SCAN_INTERVAL,
    CONF_SELECTOR,
    CONF_SOURCE_NAME,
    CONF_SOURCE_TYPE,
    CONF_STATE_CLASS,
    CONF_UNIT,
    CONF_URL,
    CONF_VALUE_TYPE,
    CONF_VERIFY_SSL,
    DATE_FORMATS,
    DEFAULT_FAILURE_MODE,
    DEFAULT_LONG_TEXT_POLICY,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
    FAILURE_MODES,
    FAILURE_UNAVAILABLE,
    LIST_OPERATIONS,
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_TRUNCATE,
    LONG_TEXT_UNAVAILABLE,
    MAX_READING_LENGTH,
    MAX_READINGS,
    MAX_RESPONSE_BYTES,
    METHOD_GET,
    METHOD_POST,
    NUMBER_FORMATS,
    NUMERIC_OPERATIONS,
    SOURCE_JSON,
    SOURCE_SCRAPE,
    TIME_FORMATS,
    VALUE_BINARY,
    VALUE_BOOLEAN,
    VALUE_DATE,
    VALUE_JSON,
    VALUE_NUMBER,
    VALUE_TEXT,
    VALUE_TIMESTAMP,
)
from .extraction import (
    extract_html_entities,
    extract_json_entities,
    validate_html_selector,
)
from .models import ExtractionResult, WebDataEntityConfig
from .urls import display_origin
from .values import switch_words


class ReadingSettingsError(ValueError):
    """A settings problem with an actionable category for the panel."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


_LONG_TEXT_POLICIES = [
    LONG_TEXT_TRUNCATE,
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_UNAVAILABLE,
]


def _http_url(value: str) -> str:
    """Validate a user-supplied HTTP(S) URL."""
    value = value.strip()
    if not display_origin(value):
        raise vol.Invalid("A valid HTTP or HTTPS URL is required")
    return value


def non_empty_text(value: str) -> str:
    """Return stripped text and reject empty input."""
    value = value.strip()
    if not value:
        raise vol.Invalid("Value cannot be empty")
    return value


COMMON_FIELDS: dict[Any, Any] = {
    vol.Required(CONF_URL): vol.All(str, _http_url),
    vol.Optional("body_format"): vol.In(BODY_FORMATS),
    vol.Optional(CONF_METHOD, default=METHOD_GET): vol.In([METHOD_GET, METHOD_POST]),
    vol.Optional(CONF_HEADERS): {str: str},
    vol.Optional(CONF_PAYLOAD): vol.All(str, vol.Length(max=MAX_RESPONSE_BYTES)),
    vol.Optional(CONF_VERIFY_SSL, default=DEFAULT_VERIFY_SSL): bool,
}

_WORDS = vol.All([vol.All(str, non_empty_text, vol.Length(max=150))], vol.Length(max=50))

ENTITY_SCHEMA = vol.Schema(
    {
        vol.Required("key"): vol.All(str, non_empty_text, vol.Length(max=MAX_READING_LENGTH)),
        vol.Required("name"): vol.All(str, non_empty_text, vol.Length(max=MAX_READING_LENGTH)),
        vol.Required(CONF_VALUE_TYPE, default=VALUE_TEXT): vol.In(
            [
                VALUE_TEXT,
                VALUE_NUMBER,
                VALUE_BOOLEAN,
                VALUE_JSON,
                VALUE_BINARY,
                VALUE_DATE,
                VALUE_TIMESTAMP,
            ]
        ),
        vol.Optional("number_index"): vol.All(int, vol.Range(min=0, max=99)),
        vol.Optional("pence"): bool,
        vol.Optional("decimals"): vol.All(int, vol.Range(min=0, max=12)),
        vol.Optional("custom_words_only"): bool,
        vol.Optional("word_match"): vol.In(("exact", "prefix", "literal_prefix", "contains")),
        vol.Optional("repeated_hour"): vol.In(("first", "second", "reject")),
        vol.Optional("number_format"): vol.In(NUMBER_FORMATS),
        vol.Optional("on_words"): _WORDS,
        vol.Optional("off_words"): _WORDS,
        vol.Optional("date_format"): vol.In(DATE_FORMATS),
        vol.Optional("time_format"): vol.In(TIME_FORMATS),
        vol.Optional("optional_attributes"): vol.All([str], vol.Length(max=250)),
        vol.Optional("include_hidden"): bool,
        vol.Optional("operation"): vol.In(LIST_OPERATIONS),
        vol.Optional("filter_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional("filter_value"): vol.All(str, vol.Length(max=500)),
        vol.Optional("item_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional("embedded_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional(CONF_PATH): vol.All(str, vol.Length(max=2000)),
        vol.Optional(CONF_ATTRIBUTES): vol.All(
            {vol.All(str, non_empty_text, vol.Length(max=150)): vol.All(str, vol.Length(max=2000))},
            vol.Length(max=250),
        ),
        vol.Optional(CONF_SELECTOR): vol.All(str, vol.Length(min=1, max=2000)),
        vol.Optional(CONF_INDEX, default=0): vol.All(vol.Coerce(int), vol.Range(min=0)),
        vol.Optional(CONF_ATTRIBUTE): vol.All(str, vol.Length(min=1, max=200)),
        vol.Optional("expected_match_count"): vol.All(
            int, vol.Range(min=1, max=MAX_RESPONSE_BYTES)
        ),
        vol.Optional(CONF_UNIT): vol.All(str, vol.Length(max=100)),
        vol.Optional(CONF_DEVICE_CLASS): vol.All(str, vol.Length(max=100)),
        vol.Optional(CONF_STATE_CLASS): vol.All(str, vol.Length(max=100)),
        vol.Optional(CONF_LONG_TEXT_POLICY): vol.In(_LONG_TEXT_POLICIES),
    },
    extra=vol.PREVENT_EXTRA,
)


SOURCE_FIELDS = {
    vol.Required(CONF_SOURCE_NAME): vol.All(str, non_empty_text, vol.Length(max=100)),
    vol.Required(CONF_SOURCE_TYPE): vol.In([SOURCE_JSON, SOURCE_SCRAPE]),
    vol.Required(CONF_ENTITIES): vol.All([ENTITY_SCHEMA], vol.Length(min=1, max=MAX_READINGS)),
    vol.Optional(CONF_SCAN_INTERVAL, default=DEFAULT_SCAN_INTERVAL_MINUTES): vol.All(
        vol.Coerce(int), vol.Range(min=1, max=1440)
    ),
    vol.Optional(CONF_FAILURE_MODE, default=DEFAULT_FAILURE_MODE): vol.In(FAILURE_MODES),
    vol.Optional(CONF_MAX_STALE_MINUTES): vol.All(vol.Coerce(int), vol.Range(min=1, max=525600)),
    vol.Optional(CONF_LONG_TEXT_POLICY, default=DEFAULT_LONG_TEXT_POLICY): vol.In(
        _LONG_TEXT_POLICIES
    ),
    **COMMON_FIELDS,
}


def source_data(msg: dict[str, Any]) -> dict[str, Any]:
    """Build persisted config-entry data for both creation and editing."""
    data: dict[str, Any] = {
        CONF_SOURCE_NAME: msg[CONF_SOURCE_NAME],
        CONF_SOURCE_TYPE: msg[CONF_SOURCE_TYPE],
        CONF_URL: msg[CONF_URL],
        CONF_METHOD: msg.get(CONF_METHOD, METHOD_GET),
        CONF_HEADERS: msg.get(CONF_HEADERS, {}),
        CONF_VERIFY_SSL: msg.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
        CONF_SCAN_INTERVAL: msg.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
        CONF_FAILURE_MODE: msg.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE),
        CONF_LONG_TEXT_POLICY: msg.get(CONF_LONG_TEXT_POLICY, DEFAULT_LONG_TEXT_POLICY),
        CONF_ENTITIES: msg[CONF_ENTITIES],
    }
    if "body_format" in msg:
        data["body_format"] = msg["body_format"]
    if payload := msg.get(CONF_PAYLOAD):
        data[CONF_PAYLOAD] = payload
    if msg.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE) != FAILURE_UNAVAILABLE and (
        stale := msg.get(CONF_MAX_STALE_MINUTES)
    ):
        data[CONF_MAX_STALE_MINUTES] = stale
    return data


def fetch_kwargs(msg: dict[str, Any]) -> dict[str, Any]:
    """Return common client keyword arguments from a WebSocket message."""
    return {
        "body_format": msg.get("body_format", "auto"),
        "method": msg.get(CONF_METHOD, METHOD_GET),
        "headers": msg.get(CONF_HEADERS) or None,
        "payload": msg.get(CONF_PAYLOAD),
        "verify_ssl": msg.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
    }


def _validate_entity_definitions(
    source_type: str, entities: list[dict[str, Any]], previous: list[dict[str, Any]]
) -> None:
    """Validate relationships that cannot be expressed per entity in the schema."""
    keys = [str(entity["key"]) for entity in entities]
    if len(set(keys)) != len(keys):
        raise ValueError("Each sensor in a source must have a unique key")

    stored = {e.key: e for e in map(WebDataEntityConfig.from_dict, previous)}
    for entity in entities:
        if source_type == SOURCE_JSON:
            if "embedded_path" in entity or CONF_ATTRIBUTE in entity:
                raise ValueError("HTML fields cannot be used with a JSON source")
            if "expected_match_count" in entity:
                raise ValueError("JSON sensors cannot contain an HTML match-count guard")
            if CONF_PATH not in entity and not entity.get(CONF_ATTRIBUTES):
                raise ValueError(
                    "A JSON sensor needs a state path, one or more attributes, or both"
                )
            if entity.get(CONF_VALUE_TYPE) == VALUE_JSON and CONF_PATH not in entity:
                raise ValueError("A full JSON sensor needs a JSON state path")
            if CONF_SELECTOR in entity:
                raise ValueError("JSON sensors cannot contain an HTML selector")
        else:
            if not entity.get(CONF_SELECTOR):
                raise ValueError("A selected page value is missing its selector")
            validate_html_selector(entity[CONF_SELECTOR])
            count = entity.get("expected_match_count")
            if count is not None and entity.get(CONF_INDEX, 0) >= count:
                raise ValueError("The selected match index must be below the expected match count")
            if CONF_PATH in entity:
                raise ValueError("Web page sensors cannot contain a JSON path")
            if entity.get(CONF_ATTRIBUTES):
                raise ValueError("Web page sensors cannot contain JSON attributes")
            if entity.get(CONF_VALUE_TYPE) == VALUE_JSON:
                raise ValueError("Web page sensors cannot use the full JSON value type")
        config = WebDataEntityConfig.from_dict(entity)
        try:
            _validate_settings(source_type, config)
        except ValueError as err:
            code = getattr(err, "code", "settings")
            # An old unitless reading can be re-pointed. Keep validation strict
            # for new readings and for changes to its type, unit or metadata.
            old = stored.get(config.key)
            if (
                code == "invalid_unit"
                and not config.unit
                and old
                and replace(
                    old,
                    path=config.path,
                    selector=config.selector,
                    index=config.index,
                    expected_match_count=config.expected_match_count,
                )
                == config
            ):
                continue
            raise ReadingSettingsError(code, f"{config.name}: {err}") from err


def _validate_settings(source_type: str, config: WebDataEntityConfig) -> None:
    """Apply structural checks even when the user explicitly saves offline."""
    if config.index < 0:
        raise ValueError("Choose a non-negative match index.")
    if config.pence and config.unit not in ("GBP", "GBP/kWh"):
        raise ValueError("Choose GBP or GBP/kWh to convert pence.")
    if (
        config.number_index is not None or config.decimals is not None
    ) and config.value_type != VALUE_NUMBER:
        raise ValueError("Choose Number for extraction or rounding.")
    if (
        config.custom_words_only
        or config.on_words
        or config.off_words
        or config.word_match != "exact"
    ):
        if config.value_type not in (VALUE_BOOLEAN, VALUE_BINARY):
            raise ValueError("Custom words require an on/off reading.")
        switch_words(config)
    if config.date_format != "iso" and config.value_type != VALUE_DATE:
        raise ValueError("Choose Date before choosing the date order.")
    if (
        config.time_format != "auto" or config.repeated_hour != "first"
    ) and config.value_type != VALUE_TIMESTAMP:
        raise ValueError("Choose Date and time before choosing the timestamp format.")
    for path in (
        config.path,
        config.item_path,
        config.filter_path,
        config.embedded_path,
        *config.attributes.values(),
    ):
        if path and (not path.startswith("/") or re.search(r"~(?![01])", path)):
            raise ValueError("Use JSON pointers starting with / and escape ~ as ~0.")
    if not set(config.optional_attributes).issubset(config.attributes):
        raise ValueError("Optional attributes must reference configured names.")
    if config.embedded_path is not None and config.attribute:
        raise ValueError("Choose an HTML attribute or embedded JSON.")
    is_page_list = source_type == SOURCE_SCRAPE and config.embedded_path is None
    if config.operation:
        if is_page_list and config.expected_match_count is not None:
            raise ValueError("Dynamic selectors must not use a fixed match count.")
        if source_type == SOURCE_JSON and config.path is None:
            raise ValueError("Choose a JSON array.")
        if config.operation in NUMERIC_OPERATIONS and config.value_type != VALUE_NUMBER:
            raise ValueError("This operation needs a numeric sensor.")
    if (config.filter_path is None) != (config.filter_value is None):
        raise ValueError("Supply both parts of the item filter.")
    if config.filter_path is not None or config.item_path is not None:
        if is_page_list or not config.operation:
            raise ValueError("Item paths and filters require a JSON list operation.")
    if config.operation == "count" and (config.number_index is not None or config.pence):
        raise ValueError("Counting items cannot extract a number from text or convert pence.")
    if config.operation == "count" and config.item_path:
        raise ValueError("Counting items does not use a result path.")
    if (
        config.path is None
        and source_type == SOURCE_JSON
        and (config.value_type != VALUE_TEXT or config.unit)
    ):
        raise ValueError("Choose a state path before setting a type or unit.")

    if config.value_type == VALUE_BINARY and config.device_class:
        if config.device_class not in BinarySensorDeviceClass:
            raise ValueError("Invalid binary sensor type.")
    if config.value_type != VALUE_NUMBER and not (config.value_type == VALUE_TEXT and config.unit):
        if (
            config.unit
            or config.state_class
            or (config.device_class and config.value_type != VALUE_BINARY)
        ):
            raise ValueError("Choose Number before setting a unit, measurement type or statistics.")
        return
    if config.state_class and config.state_class not in SensorStateClass:
        raise ValueError("Invalid statistics behavior.")
    if config.device_class:
        if config.device_class not in DEVICE_CLASS_STATE_CLASSES or config.device_class in {
            "date",
            "timestamp",
            "enum",
        }:
            raise ValueError("Choose a valid numeric device class.")
        units = DEVICE_CLASS_UNITS.get(config.device_class)
        if units is not None and config.unit not in units:
            raise ReadingSettingsError(
                "invalid_unit",
                f"Choose a valid unit for {config.device_class}: "
                + ", ".join(sorted(str(u) for u in units if u)),
            )
        if (
            config.state_class
            and config.state_class not in DEVICE_CLASS_STATE_CLASSES[config.device_class]
        ):
            raise ValueError("That statistics behavior does not match the device class.")


async def check_config(hass: HomeAssistant, msg: dict[str, Any]) -> None:
    """Validate metadata, CSS and request details independently of network availability."""
    request_headers_for(
        msg.get(CONF_METHOD, METHOD_GET),
        msg.get(CONF_HEADERS),
        msg.get(CONF_PAYLOAD),
        msg.get("body_format", "auto"),
    )
    previous = []
    if "entry_id" in msg:
        entry = hass.config_entries.async_get_entry(msg["entry_id"])
        if (
            entry
            and entry.domain == DOMAIN
            and entry.data[CONF_SOURCE_TYPE] == msg[CONF_SOURCE_TYPE]
        ):
            previous = entry.data[CONF_ENTITIES]
    await hass.async_add_executor_job(
        _validate_entity_definitions, msg[CONF_SOURCE_TYPE], msg[CONF_ENTITIES], previous
    )


async def sample_source(hass: HomeAssistant, msg: dict[str, Any]) -> ExtractionResult:
    """Run the exact runtime conversion path for preview, save and repair."""
    is_json = msg[CONF_SOURCE_TYPE] == SOURCE_JSON
    response = await WebDataClient(hass).async_fetch(
        msg[CONF_URL], **fetch_kwargs(msg), parse_json=is_json
    )
    configs = [WebDataEntityConfig.from_dict(entity) for entity in msg[CONF_ENTITIES]]
    return await hass.async_add_executor_job(
        extract_json_entities if is_json else extract_html_entities,
        response.json_data if is_json else response.text,
        configs,
        dt_util.DEFAULT_TIME_ZONE,
    )


async def verify_sample(hass: HomeAssistant, msg: dict[str, Any]) -> None:
    result = await sample_source(hass, msg)
    if result.extraction_errors:
        key, error = next(iter(result.extraction_errors.items()))
        name = next(entity["name"] for entity in msg[CONF_ENTITIES] if entity["key"] == key)
        raise ValueError(f"{name}: {error}")
    # Store reliable evidence from the verified response, not a truncated preview.
    for i, entity in enumerate(msg[CONF_ENTITIES]):
        if fmt := result.number_formats.get(entity["key"]):
            msg[CONF_ENTITIES][i] = {**entity, "number_format": fmt}
