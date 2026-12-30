"""WebSocket API used by the Web Data Assistant guided frontend."""

from __future__ import annotations

import reprlib
from itertools import islice
from typing import Any

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .client import WebDataClient, WebDataError
from .const import (
    CONF_ATTRIBUTE,
    CONF_ENTITIES,
    CONF_INDEX,
    CONF_SEARCH_TEXT,
    CONF_SELECTOR,
    CONF_SOURCE_TYPE,
    CONF_URL,
    DATA_WEBSOCKET_REGISTERED,
    DOMAIN,
    MAX_READINGS,
    MAX_RESPONSE_BYTES,
    SOURCE_JSON,
    SOURCE_SCRAPE,
)
from .extraction import (
    discover_json_candidates,
    discover_page_data,
    find_html_text_matches,
    preview_html_selector,
    validate_html_selector,
)
from .models import WebDataEntityConfig
from .preview import build_html_preview
from .source import (
    COMMON_FIELDS,
    ENTITY_SCHEMA,
    SOURCE_FIELDS,
    check_config,
    fetch_kwargs,
    non_empty_text,
    sample_source,
    source_data,
    verify_sample,
)
from .values import convert_value


def _escape_pointer_part(part: str) -> str:
    """Escape one RFC 6901 JSON Pointer component for preview metadata."""
    return part.replace("~", "~0").replace("/", "~1")


def _compact_preview(value: Any, limit: int = 180) -> str:
    """Return a short preview for a top-level JSON value."""
    if value is None:
        return "Unknown"
    rendered = reprlib.repr(value) if isinstance(value, (list, dict)) else str(value)
    text = " ".join(rendered.split())
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def _array_paths(data: Any) -> list[dict[str, Any]]:
    """Expose bounded array locations for the list builder, including root arrays."""
    arrays = []
    stack = [("", data)]
    visited = 0
    while stack and len(arrays) < 100 and visited < 1000:
        pointer, item = stack.pop()
        visited += 1
        if len(pointer) > 2000 or pointer.count("/") > 100:
            continue
        if isinstance(item, list):
            fields = (
                [_compact_preview(key, 50) for key in islice(item[0], 50)]
                if item and isinstance(item[0], dict)
                else []
            )
            arrays.append({"path": pointer, "length": len(item), "fields": fields})
            if item:
                stack.append((pointer + "/0", item[0]))
        if isinstance(item, dict):
            for name, child in islice(item.items(), 250):
                if isinstance(child, (dict, list)):
                    stack.append((pointer + "/" + _escape_pointer_part(name), child))
    return arrays


def _json_object_nodes(value: Any) -> list[dict[str, Any]]:
    """Return bounded object-node metadata for guided subtree selection."""
    nodes: list[dict[str, Any]] = []
    remaining = 1000

    def walk(current: Any, path: str) -> None:
        nonlocal remaining
        if len(nodes) >= 200 or not remaining or len(path) > 2000 or path.count("/") > 100:
            return
        if isinstance(current, dict):
            fields = []
            children = []
            for name, child in islice(current.items(), min(250, remaining)):
                field_path = f"{path}/{_escape_pointer_part(str(name))}"
                if len(field_path) > 2000:
                    continue
                fields.append(
                    {
                        "name": str(name),
                        "path": field_path,
                        "preview": _compact_preview(child),
                        "value_type": type(child).__name__,
                    }
                )
                if isinstance(child, (dict, list)):
                    children.append((child, field_path))
            remaining -= len(fields)
            nodes.append({"path": path, "fields": fields, "truncated": len(fields) < len(current)})
            for child, field_path in children:
                walk(child, field_path)
        elif isinstance(current, list):
            for index, child in enumerate(current):
                if len(nodes) >= 200 or not remaining:
                    return
                if isinstance(child, (dict, list)):
                    walk(child, f"{path}/{index}")

    walk(value, "")
    return nodes


def _json_preview(data: Any) -> dict[str, Any]:
    """Build bounded tree, object and list metadata off HA's event loop."""
    discovered, truncated = discover_json_candidates(data)
    object_nodes = _json_object_nodes(data)
    return {
        "values": [
            {
                "path": candidate.path,
                "display_path": candidate.display_path,
                "preview": candidate.preview,
                "value_type": type(candidate.value).__name__,
                # Only offer exact filters when the existing preview is lossless.
                # Never send the full contents of truncated or normalised strings.
                "filterable": (
                    type(candidate.value) in (str, int)
                    and bool(candidate.preview)
                    and str(candidate.value) == candidate.preview
                ),
            }
            for candidate in discovered
        ],
        "truncated": truncated,
        "root_type": type(data).__name__,
        "root_fields": object_nodes[0]["fields"]
        if object_nodes and not object_nodes[0]["path"]
        else [],
        "object_nodes": object_nodes,
        "arrays": _array_paths(data),
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_json",
        **COMMON_FIELDS,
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
            **fetch_kwargs(msg),
            parse_json=True,
        )
    except WebDataError as err:
        connection.send_error(msg["id"], "fetch_failed", str(err))
        return

    preview = await hass.async_add_executor_job(_json_preview, response.json_data)
    connection.send_result(
        msg["id"],
        {
            "status": response.status,
            "content_type": response.content_type,
            **preview,
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_html",
        **COMMON_FIELDS,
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
            **fetch_kwargs(msg),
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
        vol.Required(CONF_SEARCH_TEXT): vol.All(str, non_empty_text, vol.Length(max=500)),
        **COMMON_FIELDS,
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
            **fetch_kwargs(msg),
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
        vol.Required(CONF_SELECTOR): vol.All(str, non_empty_text, vol.Length(max=2000)),
        vol.Optional(CONF_INDEX, default=0): vol.All(int, vol.Range(min=0, max=MAX_RESPONSE_BYTES)),
        vol.Optional(CONF_ATTRIBUTE): vol.All(str, non_empty_text, vol.Length(max=200)),
        **COMMON_FIELDS,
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
            **fetch_kwargs(msg),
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
        **SOURCE_FIELDS,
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
    try:
        await check_config(hass, msg)
    except (ValueError, WebDataError) as err:
        connection.send_error(msg["id"], getattr(err, "code", "invalid_entities"), str(err))
        return

    try:
        await verify_sample(hass, msg)
    except (WebDataError, KeyError, TypeError, ValueError) as err:
        connection.send_error(msg["id"], "validation_failed", str(err))
        return

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
        data={"_panel_create": True, **source_data(msg)},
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
        **COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_discover_page_data(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Discover attributes and JSON blocks from the original HTML response."""
    try:
        response = await WebDataClient(hass).async_fetch(msg[CONF_URL], **fetch_kwargs(msg))
        matches = await hass.async_add_executor_job(discover_page_data, response.text)
    except (WebDataError, ValueError, RecursionError) as err:
        connection.send_error(msg["id"], "discovery_failed", str(err))
        return
    connection.send_result(msg["id"], {"matches": matches})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview_value",
        vol.Required("entity"): ENTITY_SCHEMA,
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
        value = convert_value(msg["value"], config, dt_util.DEFAULT_TIME_ZONE)
        if config.decimals is not None and type(value) in (float, int):
            value = round(value, config.decimals)
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_value", str(err))
        return
    connection.send_result(msg["id"], {"preview": _compact_preview(value)})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/test_source",
        vol.Optional("entry_id"): str,
        vol.Required(CONF_SOURCE_TYPE): vol.In([SOURCE_JSON, SOURCE_SCRAPE]),
        vol.Required(CONF_ENTITIES): vol.All([ENTITY_SCHEMA], vol.Length(min=1, max=MAX_READINGS)),
        **COMMON_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_test_source(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Test a draft without persisting it and report each broken selection."""
    try:
        await check_config(hass, msg)
        result = await sample_source(hass, msg)
    except (ValueError, WebDataError) as err:
        connection.send_error(msg["id"], getattr(err, "code", "test_failed"), str(err))
        return
    empty = [key for key, value in result.values.items() if value is None]
    connection.send_result(
        msg["id"],
        {
            "values": {key: _compact_preview(value) for key, value in result.values.items()},
            **({"empty_keys": empty} if empty else {}),
            "errors": result.extraction_errors,
            **({"error_codes": result.error_codes} if result.error_codes else {}),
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
