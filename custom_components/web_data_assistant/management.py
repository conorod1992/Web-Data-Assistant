"""Admin-only source management API for Web Data Assistant."""

from __future__ import annotations

import logging
from dataclasses import replace
from functools import wraps
from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .client import WebDataError
from .const import (
    BODY_FORMATS,
    CONF_ATTRIBUTES,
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
    CONF_URL,
    CONF_VALUE_TYPE,
    CONF_VERIFY_SSL,
    DATA_MANAGEMENT_REGISTERED,
    DEFAULT_FAILURE_MODE,
    DEFAULT_LONG_TEXT_POLICY,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
    FAILURE_MODES,
    MAX_READINGS,
    MAX_RESPONSE_BYTES,
    METHOD_GET,
    SOURCE_JSON,
    VALUE_NUMBER,
    VALUE_TEXT,
)
from .coordinator import WebDataCoordinator
from .models import WebDataEntityConfig
from .source import (
    ENTITY_SCHEMA,
    SOURCE_FIELDS,
    check_config,
    fetch_kwargs,
    non_empty_text,
    source_data,
    verify_sample,
)
from .urls import display_origin

_LOGGER = logging.getLogger(__name__)


async def _reload(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Treat an exception during reload like a failed setup without leaking request data."""
    try:
        return await hass.config_entries.async_reload(entry.entry_id)
    except Exception as err:
        _LOGGER.warning("Source reload failed (%s)", type(err).__name__)
        return False


async def _apply_change(hass: HomeAssistant, entry: ConfigEntry, **changes: Any) -> str | None:
    """Keep title, data and options together until the edited entry has loaded."""
    previous = {"title": entry.title, "data": dict(entry.data), "options": dict(entry.options)}
    registry = er.async_get(hass)
    original_ids = {
        row.entity_id for row in er.async_entries_for_config_entry(registry, entry.entry_id)
    }
    hass.config_entries.async_update_entry(entry, **changes)
    committed = False
    try:
        committed = await _reload(hass, entry)
    finally:
        # Also undo the persistent change if HA cancels the reload during shutdown.
        if not committed:
            hass.config_entries.async_update_entry(entry, **previous)

    if committed:
        return None

    recovered = await _reload(hass, entry)
    if recovered:
        previous_keys = {
            (config.platform, f"{entry.entry_id}_{config.key}")
            for config in map(WebDataEntityConfig.from_dict, previous["data"][CONF_ENTITIES])
        }
        previous_keys.add(("sensor", f"{entry.entry_id}:source_status"))
        for row in er.async_entries_for_config_entry(registry, entry.entry_id):
            if (
                row.platform == DOMAIN
                and row.entity_id not in original_ids
                and (row.domain, row.unique_id) not in previous_keys
            ):
                registry.async_remove(row.entity_id)
        return "Home Assistant could not load the change. The previous settings were restored."
    return (
        "The previous settings were restored, but the source could not be reloaded. "
        "Check Home Assistant's logs before trying again."
    )


def _exclusive_change(handler):
    """Prevent overlapping edits, repairs and removals during validation or rollback."""

    @wraps(handler)
    async def guarded(hass, connection, msg):
        busy = hass.data[DOMAIN].setdefault("changing_entries", set())
        entry_id = msg["entry_id"]
        if entry_id in busy:
            connection.send_error(
                msg["id"], "busy", "Another change is in progress. Try again shortly."
            )
            return
        busy.add(entry_id)
        try:
            await handler(hass, connection, msg)
        finally:
            busy.discard(entry_id)

    return guarded


def _find_entry(hass: HomeAssistant, entry_id: str) -> ConfigEntry | None:
    """Return one Web Data Assistant config entry by ID."""
    return next(
        (
            entry
            for entry in hass.config_entries.async_entries(DOMAIN)
            if entry.entry_id == entry_id
        ),
        None,
    )


def _entry_snapshot(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, Any]:
    """Return non-sensitive management metadata for one source entry."""
    coordinator: WebDataCoordinator | None = None
    if entry.state == ConfigEntryState.LOADED:
        coordinator = entry.runtime_data

    last_successful_update = None
    source_available = False
    source_error = None
    extraction_error_count = 0
    extraction_issues: list[dict[str, Any]] = []
    if coordinator is not None:
        source_available = coordinator.last_update_success
        source_error = coordinator.last_source_error
        if coordinator.last_successful_update is not None:
            last_successful_update = coordinator.last_successful_update.isoformat()
        if source_available and coordinator.data is not None:
            extraction_error_count = len(coordinator.data.extraction_errors)
            entities_by_key = {
                str(entity.get("key")): entity for entity in entry.data.get(CONF_ENTITIES, [])
            }
            for key, error in coordinator.data.extraction_errors.items():
                entity = entities_by_key.get(str(key), {})
                attributes = entity.get(CONF_ATTRIBUTES, {})
                repairable = bool(
                    (
                        entry.data.get(CONF_SOURCE_TYPE) == SOURCE_JSON
                        and entity.get(CONF_PATH) is not None
                        and not attributes
                    )
                    or (entry.data.get(CONF_SOURCE_TYPE) != SOURCE_JSON and entity.get("selector"))
                )
                if entity.get("operation") or "embedded_path" in entity:
                    repairable = False
                if entry.data.get(CONF_SOURCE_TYPE) == SOURCE_JSON:
                    target_parts: list[str] = []
                    if entity.get(CONF_PATH) is not None:
                        target_parts.append(f"State path: {entity[CONF_PATH]}")
                    target_parts.extend(
                        f"Attribute {name}: {path}" for name, path in attributes.items()
                    )
                    target = " · ".join(target_parts) or "JSON extraction"
                else:
                    target = (
                        f"Selector: {entity.get(CONF_SELECTOR, '(missing)')}"
                        f" · match {int(entity.get(CONF_INDEX, 0))}"
                    )
                extraction_issues.append(
                    {
                        "key": str(key),
                        "name": str(entity.get("name") or key),
                        "error": str(error),
                        "code": coordinator.data.error_codes[key],
                        "target": target,
                        "repairable": repairable,
                    }
                )

    registry = er.async_get(hass)
    sensors = [
        {
            "name": config.name,
            "entity_id": registry.async_get_entity_id(
                config.platform, DOMAIN, f"{entry.entry_id}_{config.key}"
            ),
        }
        for config in (
            WebDataEntityConfig.from_dict(item) for item in entry.data.get(CONF_ENTITIES, [])
        )
    ]
    return {
        "sensors": sensors,
        "status_entity_id": registry.async_get_entity_id(
            "sensor", DOMAIN, f"{entry.entry_id}:source_status"
        ),
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": entry.state.value,
        "source_type": entry.data.get(CONF_SOURCE_TYPE),
        "url": display_origin(str(entry.data.get(CONF_URL, ""))),
        "entity_count": len(entry.data.get(CONF_ENTITIES, [])),
        "scan_interval": entry.options.get(
            CONF_SCAN_INTERVAL,
            entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
        ),
        "failure_mode": entry.options.get(
            CONF_FAILURE_MODE,
            entry.data.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE),
        ),
        "max_stale_minutes": entry.options.get(
            CONF_MAX_STALE_MINUTES,
            entry.data.get(CONF_MAX_STALE_MINUTES),
        ),
        "source_available": source_available,
        "source_error": source_error,
        "extraction_error_count": extraction_error_count,
        "extraction_issues": extraction_issues,
        "last_successful_update": last_successful_update,
        "retry_at": coordinator.retry_at.isoformat()
        if coordinator and coordinator.retry_at
        else None,
        "last_checked": (
            coordinator.last_checked.isoformat()
            if coordinator and coordinator.last_checked
            else None
        ),
    }


def _editable_source(entry: ConfigEntry) -> dict[str, Any]:
    """Return the full stored source config for an explicit admin edit action."""
    return {
        "entry_id": entry.entry_id,
        "base_revision": entry.modified_at.isoformat(),
        "source_name": entry.title,
        "source_type": entry.data.get(CONF_SOURCE_TYPE),
        "url": entry.data.get(CONF_URL, ""),
        "method": entry.data.get(CONF_METHOD, METHOD_GET),
        "headers": entry.data.get(CONF_HEADERS, {}),
        "payload": entry.data.get(CONF_PAYLOAD),
        "body_format": entry.data.get("body_format", "auto"),
        "verify_ssl": entry.data.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
        "scan_interval": entry.options.get(
            CONF_SCAN_INTERVAL,
            entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
        ),
        "failure_mode": entry.options.get(
            CONF_FAILURE_MODE,
            entry.data.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE),
        ),
        "max_stale_minutes": entry.options.get(
            CONF_MAX_STALE_MINUTES,
            entry.data.get(CONF_MAX_STALE_MINUTES),
        ),
        "long_text_policy": entry.options.get(
            CONF_LONG_TEXT_POLICY,
            entry.data.get(CONF_LONG_TEXT_POLICY, DEFAULT_LONG_TEXT_POLICY),
        ),
        "entities": entry.data.get(CONF_ENTITIES, []),
    }


def _source_changed(
    hass: HomeAssistant,
    entry: ConfigEntry,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> bool:
    """Do not apply a resumed edit over another tab's changes or HA options."""
    # Older clients omit the revision. Still protect them from a change that
    # takes place while the remote server is responding.
    revision = entry.modified_at.isoformat()
    base = msg.setdefault("base_revision", revision)
    if base != revision and entry.state == ConfigEntryState.LOADED:
        # Only bridge contiguous learning writes. Renames, HA options and
        # other editors always break this chain, including during validation.
        updates = entry.runtime_data.format_updates
        learned = set()
        seen = set()
        while base in updates and base != revision and base not in seen:
            seen.add(base)
            base, keys = updates[base]
            learned.update(keys)
        if base == revision and msg.get(CONF_URL) == entry.data.get(CONF_URL):
            stored = {
                e.key: e for e in map(WebDataEntityConfig.from_dict, entry.data[CONF_ENTITIES])
            }
            for row in msg[CONF_ENTITIES]:
                if row["key"] in learned and row.get("number_format", "auto") == "auto":
                    current = WebDataEntityConfig.from_dict(row)
                    previous = stored[current.key]
                    if (
                        replace(current, name=previous.name, number_format=previous.number_format)
                        == previous
                    ):
                        row["number_format"] = previous.number_format
    if hass.config_entries.async_get_entry(entry.entry_id) is not entry or base != revision:
        connection.send_error(
            msg["id"],
            "source_changed",
            "This source changed while you were editing. Reopen it from Sources to see the latest settings.",
        )
        return True
    return False


async def _validate_update(hass: HomeAssistant, entry: ConfigEntry, msg: dict[str, Any]) -> None:
    """Check all settings, then verify only readings affected by the edit."""
    await check_config(hass, msg)
    old = entry.data
    stored = {e.key: e for e in map(WebDataEntityConfig.from_dict, old[CONF_ENTITIES])}
    changed = []
    for i, row in enumerate(msg[CONF_ENTITIES]):
        current = WebDataEntityConfig.from_dict(row)
        previous = stored.get(current.key)
        if current == previous:
            continue
        # The editor presents old text-with-unit readings as numbers. Preserve
        # their restore type when that is the only difference, even offline.
        if (
            previous is not None
            and previous.value_type == VALUE_TEXT
            and previous.unit
            and replace(previous, value_type=VALUE_NUMBER) == current
        ):
            msg[CONF_ENTITIES][i] = {**row, CONF_VALUE_TYPE: VALUE_TEXT}
        else:
            changed.append(i)
    if not msg.get("save_unverified"):
        if (
            msg[CONF_URL] != old[CONF_URL]
            or msg[CONF_SOURCE_TYPE] != old[CONF_SOURCE_TYPE]
            or fetch_kwargs(msg) != fetch_kwargs(old)
        ):
            await verify_sample(hass, msg)
            return
        if changed:
            subset = {**msg, CONF_ENTITIES: [msg[CONF_ENTITIES][i] for i in changed]}
            await verify_sample(hass, subset)
            for i, row in zip(changed, subset[CONF_ENTITIES], strict=True):
                msg[CONF_ENTITIES][i] = row


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/list_sources"})
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_list_sources(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return configured sources without exposing credentials or fetched values."""
    entries = hass.config_entries.async_entries(DOMAIN)
    connection.send_result(
        msg["id"],
        {"sources": [_entry_snapshot(hass, entry) for entry in entries]},
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/get_source",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_get_source(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return full editable source config only for an explicit admin request."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return
    connection.send_result(msg["id"], _editable_source(entry))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/update_source",
        vol.Required("entry_id"): str,
        vol.Optional("base_revision"): str,
        vol.Optional("save_unverified", default=False): bool,
        **SOURCE_FIELDS,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_exclusive_change
async def websocket_update_source(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Validate and update an existing source while preserving its entry identity."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return

    if _source_changed(hass, entry, connection, msg):
        return
    try:
        await _validate_update(hass, entry, msg)
    except (WebDataError, KeyError, TypeError, ValueError) as err:
        connection.send_error(msg["id"], getattr(err, "code", "validation_failed"), str(err))
        return

    if _source_changed(hass, entry, connection, msg):
        return

    def identities(items):
        return {
            (config.platform, config.key) for config in map(WebDataEntityConfig.from_dict, items)
        }

    old_keys = identities(entry.data.get(CONF_ENTITIES, []))
    new_keys = identities(msg[CONF_ENTITIES])

    new_options = dict(entry.options)
    for key in (
        CONF_SCAN_INTERVAL,
        CONF_FAILURE_MODE,
        CONF_MAX_STALE_MINUTES,
        CONF_LONG_TEXT_POLICY,
    ):
        new_options.pop(key, None)

    if error := await _apply_change(
        hass,
        entry,
        title=msg[CONF_SOURCE_NAME],
        data=source_data(msg),
        options=new_options,
    ):
        connection.send_error(msg["id"], "reload_failed", error)
        return

    registry = er.async_get(hass)
    for platform, key in old_keys - new_keys:
        entity_id = registry.async_get_entity_id(platform, DOMAIN, f"{entry.entry_id}_{key}")
        if entity_id is not None:
            registry.async_remove(entity_id)

    connection.send_result(msg["id"], _entry_snapshot(hass, entry))


async def _validate_replacement_entity(
    hass: HomeAssistant,
    entry: ConfigEntry,
    entity: dict[str, Any],
) -> dict[str, Any]:
    """Validate one replacement without requiring sibling entities to work."""
    draft = {**entry.data, "entry_id": entry.entry_id, CONF_ENTITIES: [entity]}
    await check_config(hass, draft)
    await verify_sample(hass, draft)
    return draft[CONF_ENTITIES][0]


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/repair_entity",
        vol.Required("entry_id"): str,
        vol.Optional("base_revision"): str,
        vol.Required("entity_key"): str,
        vol.Optional(CONF_PATH): vol.All(str, vol.Length(max=2000)),
        vol.Optional("selector"): vol.All(str, vol.Length(max=2000)),
        vol.Optional("index", default=0): vol.Coerce(int),
        vol.Optional("expected_match_count"): vol.All(
            int, vol.Range(min=1, max=MAX_RESPONSE_BYTES)
        ),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_exclusive_change
async def websocket_repair_entity(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Replace one broken extraction while preserving entity identity."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return

    if _source_changed(hass, entry, connection, msg):
        return
    entities = [dict(entity) for entity in entry.data.get(CONF_ENTITIES, [])]
    entity_index = next(
        (
            index
            for index, entity in enumerate(entities)
            if str(entity.get("key")) == msg["entity_key"]
        ),
        None,
    )
    if entity_index is None:
        connection.send_error(msg["id"], "not_found", "Sensor was not found")
        return

    replacement = dict(entities[entity_index])
    if replacement.get("operation") or "embedded_path" in replacement:
        connection.send_error(
            msg["id"], "not_repairable", "Use Edit to change this list or embedded reading."
        )
        return
    source_type = entry.data.get(CONF_SOURCE_TYPE)
    if source_type == SOURCE_JSON:
        if "expected_match_count" in msg:
            connection.send_error(
                msg["id"],
                "invalid_replacement",
                "Match-count guards apply only to web page sensors",
            )
            return
        if replacement.get(CONF_ATTRIBUTES):
            connection.send_error(
                msg["id"],
                "not_repairable",
                "This JSON sensor has multiple extraction paths; use Edit source to repair it",
            )
            return
        path = msg.get(CONF_PATH)
        if path is None:
            connection.send_error(
                msg["id"], "invalid_replacement", "Choose a JSON value to repair this sensor"
            )
            return
        replacement[CONF_PATH] = path
    else:
        selector = str(msg.get("selector") or "").strip()
        if not selector:
            connection.send_error(
                msg["id"], "invalid_replacement", "Choose a page value to repair this sensor"
            )
            return
        replacement["selector"] = selector
        replacement["index"] = int(msg.get("index", 0))
        # A guard belongs to the selected locator, not its predecessor. Older
        # clients may omit it; newly tested selections send their observed count.
        replacement.pop("expected_match_count", None)
        if "expected_match_count" in msg:
            replacement["expected_match_count"] = msg["expected_match_count"]

    try:
        replacement = await _validate_replacement_entity(hass, entry, replacement)
    except (WebDataError, KeyError, TypeError, ValueError) as err:
        connection.send_error(msg["id"], "validation_failed", str(err))
        return

    if _source_changed(hass, entry, connection, msg):
        return
    new_data = dict(entry.data)
    # Other readings may have learned their number format during verification.
    entities = list(entry.data[CONF_ENTITIES])
    entities[entity_index] = replacement
    new_data[CONF_ENTITIES] = entities
    if error := await _apply_change(hass, entry, data=new_data):
        connection.send_error(msg["id"], "reload_failed", error)
        return

    connection.send_result(
        msg["id"],
        {
            "entry_id": entry.entry_id,
            "entity_key": msg["entity_key"],
            "source": _entry_snapshot(hass, entry),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/refresh_source",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_exclusive_change
async def websocket_refresh_source(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Request an immediate refresh for one loaded source."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return
    if entry.state != ConfigEntryState.LOADED:
        connection.send_error(
            msg["id"],
            "not_loaded",
            "Source is not currently loaded",
        )
        return

    coordinator: WebDataCoordinator = entry.runtime_data
    if coordinator.retry_at:
        if coordinator.manual_retry_at and coordinator.manual_retry_at > dt_util.utcnow():
            connection.send_error(
                msg["id"], "retry_later", "Please wait 30 seconds before trying again."
            )
            return
        coordinator.retry_at = None
    # A user action needs a completed sample. async_request_refresh may only
    # enqueue one and return the previous snapshot during the cooldown.
    await coordinator.async_refresh()
    connection.send_result(msg["id"], _entry_snapshot(hass, entry))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/delete_source",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_exclusive_change
async def websocket_delete_source(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Remove one source through Home Assistant's config-entry lifecycle."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return

    await hass.config_entries.async_remove(entry.entry_id)
    connection.send_result(msg["id"], {"entry_id": entry.entry_id})


# A recipe intentionally cannot include a request address, body, headers, TLS
# override or entry identity. Import always opens a new, disconnected draft.
_RECIPE = vol.Schema(
    {
        vol.Required("version"): 1,
        vol.Required(CONF_SOURCE_NAME): vol.All(str, non_empty_text, vol.Length(max=100)),
        vol.Required(CONF_SOURCE_TYPE): vol.In(["json", "scrape"]),
        vol.Required(CONF_ENTITIES): vol.All([ENTITY_SCHEMA], vol.Length(min=1, max=MAX_READINGS)),
        vol.Required(CONF_METHOD): vol.In(["GET", "POST"]),
        vol.Required("body_format"): vol.In(BODY_FORMATS),
        vol.Required(CONF_SCAN_INTERVAL): vol.All(int, vol.Range(min=1, max=1440)),
        vol.Required(CONF_FAILURE_MODE): vol.In(FAILURE_MODES),
        vol.Required(CONF_LONG_TEXT_POLICY): vol.In(["truncate", "attribute_only", "unavailable"]),
        vol.Required(CONF_MAX_STALE_MINUTES): vol.Any(
            None, vol.All(int, vol.Range(min=1, max=525600))
        ),
    },
    extra=vol.PREVENT_EXTRA,
)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/export_source",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_export_source(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Share extraction rules and preferences only, with no request credentials."""
    entry = _find_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], "not_found", "Source was not found")
        return
    config = _editable_source(entry)
    recipe = {str(key): config[str(key)] for key in _RECIPE.schema if str(key) != "version"}
    recipe["version"] = 1
    # Rebuild entity definitions from known fields rather than copying arbitrary
    # future fields into a file that users may share publicly.
    recipe[CONF_ENTITIES] = [
        WebDataEntityConfig.from_dict(item).as_dict() for item in config[CONF_ENTITIES]
    ]
    connection.send_result(msg["id"], recipe)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/import_source",
        vol.Required("recipe"): _RECIPE,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_import_source(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Check a shared recipe without fetching any URL or creating any entry."""
    draft = dict(msg["recipe"])
    draft.pop("version")
    try:
        # A custom Content-Type is sensitive request metadata to re-enter later.
        await check_config(hass, {**draft, "body_format": "auto"})
    except (ValueError, WebDataError) as err:
        connection.send_error(msg["id"], "invalid_recipe", str(err))
        return
    connection.send_result(msg["id"], {**draft, "url": "", "headers": {}, "verify_ssl": True})


def async_register_management_commands(hass: HomeAssistant) -> None:
    """Register source-management WebSocket commands once."""
    domain_data = hass.data.setdefault(DOMAIN, {})
    if domain_data.get(DATA_MANAGEMENT_REGISTERED):
        return

    websocket_api.async_register_command(hass, websocket_export_source)
    websocket_api.async_register_command(hass, websocket_import_source)
    websocket_api.async_register_command(hass, websocket_list_sources)
    websocket_api.async_register_command(hass, websocket_get_source)
    websocket_api.async_register_command(hass, websocket_update_source)
    websocket_api.async_register_command(hass, websocket_repair_entity)
    websocket_api.async_register_command(hass, websocket_refresh_source)
    websocket_api.async_register_command(hass, websocket_delete_source)
    domain_data[DATA_MANAGEMENT_REGISTERED] = True
