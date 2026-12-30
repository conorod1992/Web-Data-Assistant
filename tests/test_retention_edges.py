"""Native restore data and stale deadlines during outages and recovery."""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

import pytest
from homeassistant.core import State
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed_exact,
    mock_restore_cache,
    mock_restore_cache_with_extra_data,
)

from custom_components.web_data_assistant.client import WebDataConnectionError
from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.coordinator import WebDataCoordinator
from custom_components.web_data_assistant.entity import WebRestoreData
from custom_components.web_data_assistant.models import FetchResponse
from custom_components.web_data_assistant.sensor import WebDataSensor, _truncate_state

FETCH = "custom_components.web_data_assistant.client.WebDataClient.async_fetch"
START = datetime(2026, 9, 17, 12, 0, tzinfo=UTC)


def add_entry(hass, kind="number", **settings):
    row = {"key": "x", "name": "Reading", "path": "/x", "value_type": kind, **settings}
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Example",
        data={
            "source_name": "Example",
            "url": "https://example.test",
            "source_type": "json",
            "entities": [row],
            "failure_mode": "keep_last",
            "max_stale_minutes": 20,
            "scan_interval": 60,
        },
    )
    entry.add_to_hass(hass)
    return entry


async def offline(hass, entry, value, attrs, extra=None, *, response=None):
    domain = "binary_sensor" if entry.data["entities"][0]["value_type"] == "binary" else "sensor"
    row = er.async_get(hass).async_get_or_create(
        domain,
        DOMAIN,
        f"{entry.entry_id}_x",
        suggested_object_id="reading",
        config_entry=entry,
    )
    previous = State(row.entity_id, value, attrs)
    if extra is None:
        mock_restore_cache(hass, [previous])
    else:
        mock_restore_cache_with_extra_data(hass, [(previous, extra)])
    with patch(FETCH, side_effect=[response or WebDataConnectionError("Offline")]):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    state = hass.states.get(row.entity_id)
    assert state is not None
    return state


@pytest.mark.parametrize(
    ("mode", "value", "expected"),
    [
        ("keep_last", "N/A", "unavailable"),
        ("keep_last_reading", "N/A", "21"),
        ("keep_last_reading", None, "unknown"),
    ],
)
async def test_restart_with_invalid_or_empty_input(hass, freezer, mode, value, expected):
    """Only opt-in retention can use a previous reading after a conversion failure."""
    freezer.move_to(START + timedelta(minutes=19))
    entry = add_entry(hass, unit="°C", device_class="temperature")
    hass.config_entries.async_update_entry(entry, options={"failure_mode": mode})
    extra = WebRestoreData(21, "°C", START.isoformat(), "number").as_dict()
    state = await offline(
        hass,
        entry,
        "69.8",
        {"unit_of_measurement": "°F"},
        extra,
        response=FetchResponse(200, "application/json", "", {"x": value}),
    )
    assert state.state == expected
    if expected == "21":
        assert state.attributes["last_successful_update"] == START.isoformat()
        assert state.attributes["source_available"]
        end = START + timedelta(minutes=20)
        freezer.move_to(end)
        async_fire_time_changed_exact(hass, end)
        await hass.async_block_till_done()
        assert hass.states.get(state.entity_id).state == "unavailable"
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", {"x": "12.5 °C"})):
        await entry.runtime_data.async_refresh()
    assert hass.states.get(state.entity_id).state == "12.5"


@pytest.mark.parametrize(
    ("kind", "raw", "display", "expected"),
    [
        ("number", 21, "69.8", "21"),
        ("date", date(2026, 12, 1), "2026-12-01", "2026-12-01"),
        ("timestamp", START, START.isoformat(), START.isoformat()),
    ],
)
async def test_native_value_wins_over_display_state(hass, freezer, kind, raw, display, expected):
    freezer.move_to(START)
    units = {"unit": "°C", "device_class": "temperature"} if kind == "number" else {}
    entry = add_entry(hass, kind, attributes={"city": "/city"}, **units)
    stored = WebRestoreData(raw, units.get("unit"), START.isoformat(), kind).as_dict()
    attrs = {"city": "Dublin", "other": "ignore"}
    if units:
        attrs["unit_of_measurement"] = "°F"
    state = await offline(hass, entry, display, attrs, stored)
    assert state.state == expected
    assert state.attributes["city"] == "Dublin" and "other" not in state.attributes
    assert state.attributes["last_successful_update"] == START.isoformat()
    assert state.attributes["device_class"] == units.get("device_class", kind)


@pytest.mark.parametrize(
    ("unit", "stored", "kind"),
    [("°F", True, "number"), ("°F", False, "number"), ("°C", True, "text")],
)
async def test_never_reinterpret_incompatible_native_or_legacy_values(hass, unit, stored, kind):
    entry = add_entry(hass, unit="°C", device_class="temperature")
    extra = (
        WebRestoreData(69.8, unit, dt_util.utcnow().isoformat(), kind).as_dict() if stored else None
    )
    state = await offline(hass, entry, "69.8", {"unit_of_measurement": unit}, extra)
    assert state.state == "unavailable"


@pytest.mark.parametrize("value", ["on", "off"])
async def test_binary_restore_without_freshness_uses_prior_update_time(hass, freezer, value):
    freezer.move_to(START)
    state = await offline(hass, add_entry(hass, "binary", device_class="door"), value, {})
    assert state.state == value
    assert state.attributes["last_successful_update"] == START.isoformat()


@pytest.mark.parametrize(
    "timestamp", ["invalid", "2026-09-17T11:00:00", "2026-02-31T12:00:00+00:00"]
)
async def test_bad_restore_timestamp_cannot_break_entity_setup(hass, freezer, timestamp):
    freezer.move_to(START)
    state = await offline(hass, add_entry(hass), "42", {"last_successful_update": timestamp})
    assert state.state == "42"
    assert state.attributes["last_successful_update"] == START.isoformat()


async def test_document_restore_needs_the_private_payload(hass):
    document = {"stations": ["Dublin", "Galway"]}
    state = await offline(hass, add_entry(hass, "json", path=""), "Loaded", {"data": document})
    assert state.state == "Loaded" and state.attributes["data"] == document
    missing = await offline(hass, add_entry(hass, "json", path=""), "Loaded", {})
    assert missing.state == "unavailable"


async def test_already_expired_value_is_not_rescheduled(hass, freezer):
    freezer.move_to(START)
    previous = (START - timedelta(minutes=20)).isoformat()
    with patch(
        "custom_components.web_data_assistant.entity.async_track_point_in_utc_time"
    ) as timer:
        state = await offline(hass, add_entry(hass), "5", {"last_successful_update": previous})
    assert state.state == "unavailable"
    timer.assert_not_called()


async def test_recovery_cancels_the_old_deadline(hass, freezer):
    freezer.move_to(START)
    entry = add_entry(hass)
    state = await offline(hass, entry, "5", {"last_successful_update": START.isoformat()})
    assert state.state == "5"
    freezer.move_to(START + timedelta(minutes=1))
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", {"x": 8})):
        await entry.runtime_data.async_refresh()
        await hass.async_block_till_done()
    deadline = START + timedelta(minutes=20)
    freezer.move_to(deadline)
    async_fire_time_changed_exact(hass, deadline)
    await hass.async_block_till_done()
    recovered = hass.states.get(state.entity_id)
    assert recovered.state == "8" and recovered.attributes["source_available"]
    assert "last_successful_update" not in recovered.attributes


async def test_unsolicited_not_modified_cannot_bootstrap_a_reading(hass):
    entry = add_entry(hass)
    with patch(FETCH, return_value=FetchResponse(304, "", "", not_modified=True)):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    coordinator = entry.runtime_data
    assert not coordinator.last_update_success and "304" in coordinator.last_source_error
    assert coordinator.value_for("x") is None and coordinator.attributes_for("x") == {}
    assert coordinator.last_successful_update is None


async def test_missing_value_and_unknown_freshness_cannot_extend_retention(hass):
    entry = add_entry(hass)
    coordinator = WebDataCoordinator(hass, entry)
    sensor = WebDataSensor(coordinator, entry, coordinator.entity_configs[0])
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", {})):
        await coordinator.async_refresh()
    assert not sensor.available and "not found" in sensor.extra_state_attributes["extraction_error"]
    with patch(FETCH, side_effect=WebDataConnectionError("Offline")):
        await coordinator.async_refresh()
    with patch(
        "custom_components.web_data_assistant.entity.async_track_point_in_utc_time"
    ) as timer:
        sensor._schedule_stale_expiry()
        timer.assert_not_called()
    coordinator.data.extraction_errors.clear()
    coordinator.data.values["x"] = 0
    coordinator.last_successful_update = None
    sensor._schedule_stale_expiry()
    assert sensor._cancel_stale_timer is None
    assert not sensor.available


async def test_long_text_unavailable_policy_still_bounds_native_values(hass):
    assert _truncate_state(123) == 123 and _truncate_state("short") == "short"
    entry = add_entry(hass, "text", long_text_policy="unavailable")
    coordinator = WebDataCoordinator(hass, entry)
    sensor = WebDataSensor(coordinator, entry, coordinator.entity_configs[0])
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", {"x": "a" * 300})):
        await coordinator.async_refresh()
    assert not sensor.available
    assert sensor.native_value == "a" * 255
    assert sensor.extra_state_attributes["full_value"] == "a" * 300


async def test_offline_restart_does_not_convert_the_price_twice(hass, freezer):
    freezer.move_to(START)
    entry = add_entry(hass, unit="GBP/kWh", pence=True, number_index=1, decimals=3)
    extra = WebRestoreData(0.253, "GBP/kWh", START.isoformat(), "number").as_dict()
    state = await offline(hass, entry, "0.253", {"unit_of_measurement": "GBP/kWh"}, extra)
    assert state.state == "0.253"
