"""WebSocket API used by the Web Data Assistant guided frontend."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.components import websocket_api
from homeassistant.components.binary_sensor import BinarySensorDeviceClass
from homeassistant.components.sensor import SensorStateClass
from homeassistant.components.sensor.const import (
    DEVICE_CLASS_STATE_CLASSES,
    DEVICE_CLASS_UNITS,
)
from homeassistant.core import HomeAssistant

from .client import WebDataClient, WebDataError, request_headers_for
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
    CONF_SEARCH_TEXT,
    CONF_SELECTOR,
    CONF_SOURCE_NAME,
    CONF_SOURCE_TYPE,
    CONF_STATE_CLASS,
    CONF_UNIT,
    CONF_URL,
    CONF_VALUE_TYPE,
    CONF_VERIFY_SSL,
    DATA_WEBSOCKET_REGISTERED,
    DEFAULT_FAILURE_MODE,
    DEFAULT_LONG_TEXT_POLICY,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
    FAILURE_KEEP_LAST,
    FAILURE_UNAVAILABLE,
    LIST_OPERATIONS,
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_TRUNCATE,
    LONG_TEXT_UNAVAILABLE,
    MAX_RESPONSE_BYTES,
    METHOD_GET,
    METHOD_POST,
    NUMBER_FORMATS,
    NUMERIC_OPERATIONS,
    SOURCE_JSON,
    SOURCE_SCRAPE,
    VALUE_BINARY,
    VALUE_BOOLEAN,
    VALUE_DATE,
    VALUE_JSON,
    VALUE_NUMBER,
    VALUE_TEXT,
    VALUE_TIMESTAMP,
)
from .extraction import (
    discover_json_candidates,
    discover_page_data,
    extract_html_entities,
    extract_json_entities,
    find_html_text_matches,
    preview_html_selector,
    validate_html_selector,
)
from .models import ExtractionResult, WebDataEntityConfig
from .preview import build_html_preview
from .values import convert_value

_LONG_TEXT_POLICIES = [
    LONG_TEXT_TRUNCATE,
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_UNAVAILABLE,
]


def _http_url(value: str) -> str:
    """Validate a user-supplied HTTP(S) URL."""
    value = value.strip()
    try:
        parts = urlsplit(value)
        _ = parts.port
    except ValueError as err:
        raise vol.Invalid("Check the URL and port") from err
    if (
        parts.scheme.casefold() not in {"http", "https"}
        or not parts.hostname
        or re.search(r"[\s{}]", parts.netloc)
    ):
        raise vol.Invalid("A valid HTTP or HTTPS URL is required")
    return value


def _non_empty_text(value: str) -> str:
    """Return stripped text and reject empty input."""
    value = value.strip()
    if not value:
        raise vol.Invalid("Value cannot be empty")
    return value


def _escape_pointer_part(part: str) -> str:
    """Escape one RFC 6901 JSON Pointer component for preview metadata."""
    return part.replace("~", "~0").replace("/", "~1")


def _compact_preview(value: Any, limit: int = 180) -> str:
    """Return a short preview for a top-level JSON value."""
    text = " ".join(str(value).replace("\n", " ").split())
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def _array_paths(data: Any) -> list[dict[str, Any]]:
    """Expose bounded array locations for the list builder, including root arrays."""
    arrays = []
    stack = [("", data)]
    visited = 0
    while stack and len(arrays) < 100 and visited < 1000:
        pointer, item = stack.pop()
        visited += 1
        if isinstance(item, list):
            fields = list(item[0])[:50] if item and isinstance(item[0], dict) else []
            arrays.append({"path": pointer, "length": len(item), "fields": fields})
            if item:
                stack.append((pointer + "/0", item[0]))
        if isinstance(item, dict):
            for name, child in list(item.items())[:250]:
                if isinstance(child, (dict, list)):
                    stack.append((pointer + "/" + _escape_pointer_part(name), child))
    return arrays


def _json_object_nodes(value: Any) -> list[dict[str, Any]]:
    """Return bounded object-node metadata for guided subtree selection."""
    nodes: list[dict[str, Any]] = []
    max_nodes = 200

    def walk(current: Any, path: str) -> None:
        if len(nodes) >= max_nodes:
            return
        if isinstance(current, dict):
            fields = [
                {
                    "name": str(name),
                    "path": (
                        f"{path}/{_escape_pointer_part(str(name))}"
                        if path
                        else f"/{_escape_pointer_part(str(name))}"
                    ),
                    "preview": _compact_preview(child),
                    "value_type": type(child).__name__,
                }
                for name, child in current.items()
            ]
            nodes.append({"path": path, "fields": fields})
            for field, child in zip(fields, current.values(), strict=False):
                if isinstance(child, (dict, list)):
                    walk(child, field["path"])
            return

        if isinstance(current, list):
            for index, child in enumerate(current):
                if len(nodes) >= max_nodes:
                    return
                if isinstance(child, (dict, list)):
                    child_path = f"{path}/{index}" if path else f"/{index}"
                    walk(child, child_path)

    walk(value, "")
    return nodes


_COMMON_FIELDS: dict[Any, Any] = {
    vol.Required(CONF_URL): vol.All(str, _http_url),
    vol.Optional("body_format"): vol.In(BODY_FORMATS),
    vol.Optional(CONF_METHOD, default=METHOD_GET): vol.In([METHOD_GET, METHOD_POST]),
    vol.Optional(CONF_HEADERS): {str: str},
    vol.Optional(CONF_PAYLOAD): vol.All(str, vol.Length(max=MAX_RESPONSE_BYTES)),
    vol.Optional(CONF_VERIFY_SSL, default=DEFAULT_VERIFY_SSL): bool,
}

_ENTITY_SCHEMA = vol.Schema(
    {
        vol.Required("key"): vol.All(str, _non_empty_text, vol.Length(max=150)),
        vol.Required("name"): vol.All(str, _non_empty_text, vol.Length(max=150)),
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
        vol.Optional("number_format"): vol.In(NUMBER_FORMATS),
        vol.Optional("optional_attributes"): vol.All([str], vol.Length(max=250)),
        vol.Optional("operation"): vol.In(LIST_OPERATIONS),
        vol.Optional("filter_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional("filter_value"): vol.All(str, vol.Length(max=500)),
        vol.Optional("item_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional("embedded_path"): vol.All(str, vol.Length(max=2000)),
        vol.Optional(CONF_PATH): vol.All(str, vol.Length(max=2000)),
        vol.Optional(CONF_ATTRIBUTES): {
            vol.All(str, _non_empty_text, vol.Length(max=150)): vol.All(str, vol.Length(max=2000))
        },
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


def _fetch_kwargs(msg: dict[str, Any]) -> dict[str, Any]:
    """Return common client keyword arguments from a WebSocket message."""
    return {
        "body_format": msg.get("body_format", "auto"),
        "method": msg.get(CONF_METHOD, METHOD_GET),
        "headers": msg.get(CONF_HEADERS),
        "payload": msg.get(CONF_PAYLOAD),
        "verify_ssl": msg.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
    }


def _validate_entity_definitions(source_type: str, entities: list[dict[str, Any]]) -> None:
    """Validate relationships that cannot be expressed per entity in the schema."""
    keys = [str(entity["key"]) for entity in entities]
    if len(set(keys)) != len(keys):
        raise ValueError("Each sensor in a source must have a unique key")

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
        _validate_settings(source_type, WebDataEntityConfig.from_dict(entity))


def _validate_settings(source_type: str, config: WebDataEntityConfig) -> None:
    """Apply structural checks even when the user explicitly saves offline."""
    if config.index < 0:
        raise ValueError("Choose a non-negative match index.")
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
            raise ValueError(
                f"Choose a valid unit for {config.device_class}: "
                + ", ".join(sorted(str(u) for u in units if u))
            )
        if (
            config.state_class
            and config.state_class not in DEVICE_CLASS_STATE_CLASSES[config.device_class]
        ):
            raise ValueError("That statistics behavior does not match the device class.")


async def _check_config(hass: HomeAssistant, msg: dict[str, Any]) -> None:
    """Validate metadata, CSS and request details independently of network availability."""
    request_headers_for(
        msg.get(CONF_METHOD, METHOD_GET),
        msg.get(CONF_HEADERS),
        msg.get(CONF_PAYLOAD),
        msg.get("body_format", "auto"),
    )
    await hass.async_add_executor_job(
        _validate_entity_definitions, msg[CONF_SOURCE_TYPE], msg[CONF_ENTITIES]
    )


async def _sample(hass: HomeAssistant, msg: dict[str, Any]) -> ExtractionResult:
    """Run the exact runtime conversion path for preview, save and repair."""
    is_json = msg[CONF_SOURCE_TYPE] == SOURCE_JSON
    response = await WebDataClient(hass).async_fetch(
        msg[CONF_URL], **_fetch_kwargs(msg), parse_json=is_json
    )
    configs = [WebDataEntityConfig.from_dict(entity) for entity in msg[CONF_ENTITIES]]
    return await hass.async_add_executor_job(
        extract_json_entities if is_json else extract_html_entities,
        response.json_data if is_json else response.text,
        configs,
    )


async def _verify_sample(hass: HomeAssistant, msg: dict[str, Any]) -> None:
    result = await _sample(hass, msg)
    if result.extraction_errors:
        key, error = next(iter(result.extraction_errors.items()))
        name = next(entity["name"] for entity in msg[CONF_ENTITIES] if entity["key"] == key)
        raise ValueError(f"{name}: {error}")


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_json",
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_preview_json(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Fetch JSON and return values suitable for guided selection."""
    client = WebDataClient(hass)
    try:
        response = await client.async_fetch(
            msg[CONF_URL],
            **_fetch_kwargs(msg),
            parse_json=True,
        )
    except WebDataError as err:
        connection.send_error(msg["id"], "fetch_failed", str(err))
        return

    discovered, truncated = discover_json_candidates(response.json_data)
    candidates = [
        {
            "path": candidate.path,
            "display_path": candidate.display_path,
            "preview": candidate.preview,
            "value_type": type(candidate.value).__name__,
        }
        for candidate in discovered
    ]

    object_nodes = await hass.async_add_executor_job(_json_object_nodes, response.json_data)
    root_fields: list[dict[str, Any]] = []
    if object_nodes and object_nodes[0]["path"] == "":
        root_fields = object_nodes[0]["fields"]

    connection.send_result(
        msg["id"],
        {
            "status": response.status,
            "content_type": response.content_type,
            "values": candidates,
            "truncated": truncated,
            "root_type": type(response.json_data).__name__,
            "root_fields": root_fields,
            "object_nodes": object_nodes,
            "arrays": _array_paths(response.json_data),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_html",
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_preview_html(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Fetch HTML and return a sanitised preview document for compatibility."""
    client = WebDataClient(hass)
    try:
        response = await client.async_fetch(
            msg[CONF_URL],
            **_fetch_kwargs(msg),
            parse_json=False,
        )
        preview_html, elements = await hass.async_add_executor_job(
            build_html_preview,
            response.text,
            msg[CONF_URL],
        )
    except WebDataError as err:
        connection.send_error(msg["id"], "fetch_failed", str(err))
        return
    except (TypeError, ValueError) as err:
        connection.send_error(msg["id"], "preview_failed", str(err))
        return

    connection.send_result(
        msg["id"],
        {
            "status": response.status,
            "content_type": response.content_type,
            "html": preview_html,
            "elements": {preview_id: element.as_dict() for preview_id, element in elements.items()},
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/search_html",
        vol.Required(CONF_SEARCH_TEXT): vol.All(str, _non_empty_text, vol.Length(max=500)),
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_search_html(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Find the smallest page elements containing user-entered visible text."""
    client = WebDataClient(hass)
    try:
        response = await client.async_fetch(
            msg[CONF_URL],
            **_fetch_kwargs(msg),
            parse_json=False,
        )
        matches = await hass.async_add_executor_job(
            find_html_text_matches,
            response.text,
            msg[CONF_SEARCH_TEXT],
        )
    except WebDataError as err:
        connection.send_error(msg["id"], "fetch_failed", str(err))
        return
    except (TypeError, ValueError) as err:
        connection.send_error(msg["id"], "search_failed", str(err))
        return

    connection.send_result(
        msg["id"],
        {
            "matches": [
                {
                    "selector": match.selector,
                    "index": match.index,
                    "text": match.text,
                    "context": match.context,
                    "tag": match.tag,
                    "candidates": match.candidates,
                    "match_count": match.candidates[0]["match_count"] if match.candidates else None,
                }
                for match in matches
            ]
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/test_html_selector",
        vol.Required(CONF_SELECTOR): vol.All(str, _non_empty_text, vol.Length(max=2000)),
        vol.Optional(CONF_INDEX, default=0): vol.All(int, vol.Range(min=0, max=MAX_RESPONSE_BYTES)),
        vol.Optional(CONF_ATTRIBUTE): vol.All(str, _non_empty_text, vol.Length(max=200)),
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_test_html_selector(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Test a proposed selector without changing configuration or entity state."""
    try:
        await hass.async_add_executor_job(validate_html_selector, msg[CONF_SELECTOR])
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_selector", str(err))
        return
    try:
        response = await WebDataClient(hass).async_fetch(
            msg[CONF_URL],
            **_fetch_kwargs(msg),
            parse_json=False,
        )
        result = await hass.async_add_executor_job(
            preview_html_selector,
            response.text,
            msg[CONF_SELECTOR],
            msg[CONF_INDEX],
            msg.get(CONF_ATTRIBUTE),
        )
    except WebDataError as err:
        connection.send_error(msg["id"], "fetch_failed", str(err))
        return
    except (KeyError, TypeError, ValueError) as err:
        connection.send_error(msg["id"], "invalid_selection", str(err))
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/create_source",
        vol.Required(CONF_SOURCE_NAME): vol.All(str, _non_empty_text, vol.Length(max=100)),
        vol.Required(CONF_SOURCE_TYPE): vol.In([SOURCE_JSON, SOURCE_SCRAPE]),
        vol.Required(CONF_ENTITIES): vol.All([_ENTITY_SCHEMA], vol.Length(min=1, max=100)),
        vol.Optional(CONF_SCAN_INTERVAL, default=DEFAULT_SCAN_INTERVAL_MINUTES): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=1440)
        ),
        vol.Optional(CONF_FAILURE_MODE, default=DEFAULT_FAILURE_MODE): vol.In(
            [FAILURE_UNAVAILABLE, FAILURE_KEEP_LAST]
        ),
        vol.Optional(CONF_MAX_STALE_MINUTES): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=525600)
        ),
        vol.Optional(CONF_LONG_TEXT_POLICY, default=DEFAULT_LONG_TEXT_POLICY): vol.In(
            _LONG_TEXT_POLICIES
        ),
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_create_source(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Validate a panel-built source and create it through the config flow."""
    source_type = msg[CONF_SOURCE_TYPE]
    entities = msg[CONF_ENTITIES]

    try:
        await _check_config(hass, msg)
    except (ValueError, WebDataError) as err:
        connection.send_error(msg["id"], "invalid_entities", str(err))
        return

    try:
        await _verify_sample(hass, msg)
    except (WebDataError, KeyError, TypeError, ValueError) as err:
        connection.send_error(msg["id"], "validation_failed", str(err))
        return

    data: dict[str, Any] = {
        "_panel_create": True,
        CONF_SOURCE_NAME: msg[CONF_SOURCE_NAME],
        CONF_SOURCE_TYPE: source_type,
        CONF_URL: msg[CONF_URL],
        CONF_METHOD: msg.get(CONF_METHOD, METHOD_GET),
        CONF_HEADERS: msg.get(CONF_HEADERS, {}),
        CONF_VERIFY_SSL: msg.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
        CONF_SCAN_INTERVAL: msg.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
        CONF_FAILURE_MODE: msg.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE),
        CONF_LONG_TEXT_POLICY: msg.get(CONF_LONG_TEXT_POLICY, DEFAULT_LONG_TEXT_POLICY),
        CONF_ENTITIES: entities,
    }
    if "body_format" in msg:
        data["body_format"] = msg["body_format"]
    if payload := msg.get(CONF_PAYLOAD):
        data[CONF_PAYLOAD] = payload
    if stale := msg.get(CONF_MAX_STALE_MINUTES):
        data[CONF_MAX_STALE_MINUTES] = stale

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
        data=data,
    )
    entry = result.get("result")
    entry_id = getattr(entry, "entry_id", None)
    if entry_id is None:
        connection.send_error(
            msg["id"],
            "create_failed",
            "Home Assistant did not create the source entry",
        )
        return

    connection.send_result(msg["id"], {"entry_id": entry_id})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/discover_page_data",
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_discover_page_data(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Discover attributes and JSON blocks from the original HTML response."""
    try:
        response = await WebDataClient(hass).async_fetch(msg[CONF_URL], **_fetch_kwargs(msg))
        matches = await hass.async_add_executor_job(discover_page_data, response.text)
    except (WebDataError, ValueError, RecursionError) as err:
        connection.send_error(msg["id"], "discovery_failed", str(err))
        return
    connection.send_result(msg["id"], {"matches": matches})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_value",
        vol.Required("entity"): _ENTITY_SCHEMA,
        vol.Required("value"): vol.Any(str, int, float, bool, None),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_preview_value(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Show the exact conversion of a displayed sample without fetching a URL."""
    config = WebDataEntityConfig.from_dict(msg["entity"])
    try:
        value = convert_value(msg["value"], config)
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_value", str(err))
        return
    connection.send_result(msg["id"], {"preview": _compact_preview(value)})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/test_source",
        vol.Required(CONF_SOURCE_TYPE): vol.In([SOURCE_JSON, SOURCE_SCRAPE]),
        vol.Required(CONF_ENTITIES): vol.All([_ENTITY_SCHEMA], vol.Length(min=1, max=100)),
        **_COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_test_source(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Test a draft without persisting it and report each broken selection."""
    try:
        await _check_config(hass, msg)
        result = await _sample(hass, msg)
    except (ValueError, WebDataError) as err:
        connection.send_error(msg["id"], "test_failed", str(err))
        return
    connection.send_result(
        msg["id"],
        {
            "values": {key: _compact_preview(value) for key, value in result.values.items()},
            "errors": result.extraction_errors,
        },
    )


def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register frontend preview commands once for the integration."""
    domain_data = hass.data.setdefault(DOMAIN, {})
    if domain_data.get(DATA_WEBSOCKET_REGISTERED):
        return

    websocket_api.async_register_command(hass, websocket_preview_value)
    websocket_api.async_register_command(hass, websocket_test_source)
    websocket_api.async_register_command(hass, websocket_discover_page_data)
    websocket_api.async_register_command(hass, websocket_preview_json)
    websocket_api.async_register_command(hass, websocket_preview_html)
    websocket_api.async_register_command(hass, websocket_search_html)
    websocket_api.async_register_command(hass, websocket_test_html_selector)
    websocket_api.async_register_command(hass, websocket_create_source)
    domain_data[DATA_WEBSOCKET_REGISTERED] = True
