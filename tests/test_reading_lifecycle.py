"""Regression tests for transitions across many polls, requests and restarts."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed_exact,
)

from custom_components.web_data_assistant.client import WebDataConnectionError
from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.models import FetchResponse

FETCH = "custom_components.web_data_assistant.client.WebDataClient.async_fetch"
URL = "https://example.test/price"
START = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
A = {"key": "a", "name": "First", "path": "/a", "value_type": "number"}
B = {"key": "b", "name": "Second", "path": "/b", "value_type": "number"}


def response(**values):
    return FetchResponse(200, "application/json", "{}", values)


def definition(**changes):
    return {
        "source_name": "Store",
        "source_type": "json",
        "url": URL,
        "entities": [A, B],
        "scan_interval": 60,
        **changes,
    }


async def setup(hass, **changes):
    entry = MockConfigEntry(domain=DOMAIN, title="Store", data=definition(**changes))
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def state(hass, entry, key="a", platform="sensor"):
    entity_id = er.async_get(hass).async_get_entity_id(platform, DOMAIN, f"{entry.entry_id}_{key}")
    return hass.states.get(entity_id)


def issue(hass, entry):
    return ir.async_get(hass).async_get_issue(DOMAIN, f"{entry.entry_id}_extraction_failed")


@pytest.fixture
async def api(hass, hass_ws_client):
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    sequence = 0

    async def send(action, *, failure=None, **data):
        nonlocal sequence
        sequence += 1
        await client.send_json({"id": sequence, "type": f"{DOMAIN}/{action}", **data})
        reply = await client.receive_json()
        assert reply["id"] == sequence
        if failure:
            assert not reply["success"] and reply["error"]["code"] == failure, reply
            return reply["error"]["message"]
        assert reply["success"], reply
        return reply["result"]

    return send


async def test_repairs_require_the_same_reading_to_break_twice(hass):
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass)
        for readings, broken in [
            (response(a="N/A", b=3), False),
            (response(a=2), False),
            (response(a=3, b=None), False),
            (response(a="N/A", b=5), False),
            (FetchResponse(304, "", "", not_modified=True), True),
            (response(a="N/A", b="N/A"), True),
            (response(a=None, b=None), False),
            (response(a=4), False),
            (response(a=5), True),
        ]:
            fetch.return_value = readings
            await entry.runtime_data.async_refresh()
            assert bool(issue(hass, entry)) == broken
        assert await hass.config_entries.async_unload(entry.entry_id)
        assert not issue(hass, entry)


@pytest.mark.parametrize("kind", ["number", "binary"])
async def test_null_unknown_then_edit_append_and_recover(hass, api, kind):
    row = {**A, "value_type": kind}
    platform = "binary_sensor" if kind == "binary" else "sensor"
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass, entities=[row], failure_mode="keep_last_reading")
        fetch.return_value = response(a=None, b=0)
        for _ in range(2):
            await entry.runtime_data.async_refresh()
            assert not issue(hass, entry)
            assert state(hass, entry, "a", platform).state == "unknown"
        assert (await api("preview_value", entity=row, value=None))["preview"] == "Unknown"
        assert (await api("preview_json", url=URL))["values"][0]["preview"] == "Unknown"
        tested = await api(
            "test_source", entry_id=entry.entry_id, source_type="json", entities=[row, B], url=URL
        )
        assert tested == {"values": {"a": "Unknown", "b": "0"}, "errors": {}, "empty_keys": ["a"]}
        await api("update_source", entry_id=entry.entry_id, **definition(entities=[row, B]))
        assert state(hass, entry, "b").state == "0"
        assert state(hass, entry, "a", platform).state == "unknown"
        fetch.return_value = response(a=0, b=2)
        await entry.runtime_data.async_refresh()
        assert state(hass, entry, "a", platform).state == ("off" if kind == "binary" else "0")


async def test_retention_uses_per_reading_age_and_restores_attributes(hass, freezer):
    freezer.move_to(START)
    with patch(FETCH, return_value=response(a=0, b=20, town="Dublin")) as fetch:
        entry = await setup(
            hass,
            failure_mode="keep_last_reading",
            max_stale_minutes=5,
            entities=[{**A, "attributes": {"city": "/town"}}, B],
        )
        coord = entry.runtime_data
        for minutes in (1, 2, 3):
            freezer.move_to(START + timedelta(minutes=minutes))
            fetch.return_value = response(a="N/A", b=20 + minutes, town="Cork")
            await coord.async_refresh()
            first = state(hass, entry)
            assert first.state == "0"
            assert first.attributes["city"] == "Dublin"
            assert first.attributes["last_successful_update"] == START.isoformat()
            assert "earlier reading" in first.attributes["extraction_error"]
            assert state(hass, entry, "b").state == str(20 + minutes)
        # Reusing a cached response must not extend the age of a broken value.
        fetch.return_value = FetchResponse(304, "", "", not_modified=True)
        await coord.async_refresh()
        assert issue(hass, entry)
        deadline = START + timedelta(minutes=5)
        freezer.move_to(deadline)
        async_fire_time_changed_exact(hass, deadline)
        await hass.async_block_till_done()
        assert state(hass, entry).state == "unavailable"
        assert state(hass, entry, "b").state == "23"
        fetch.return_value = response(a=10, town="Galway", b="bad")
        await coord.async_refresh()
        assert state(hass, entry).state == "10"
        assert state(hass, entry).attributes["city"] == "Galway"
        assert "last_successful_update" not in state(hass, entry).attributes
        assert not issue(hass, entry)
        assert state(hass, entry, "b").state == "23"
        fetch.side_effect = WebDataConnectionError("Offline")
        await coord.async_refresh()
        assert state(hass, entry).state == "10" and state(hass, entry, "b").state == "23"


async def test_never_retain_a_reading_after_it_becomes_null(hass):
    with patch(FETCH, return_value=response(a=10, b=2)) as fetch:
        entry = await setup(hass, failure_mode="keep_last_reading")
        for value, expected in [(None, "unknown"), ("bad", "unavailable"), (0, "0")]:
            fetch.return_value = response(a=value, b=3)
            await entry.runtime_data.async_refresh()
            assert state(hass, entry).state == expected


async def test_legacy_automatic_format_learns_from_successful_strings(hass):
    with patch(FETCH, return_value=response(a="9.87 kWh", b="9,87")) as fetch:
        entry = await setup(hass, entities=[{**A, "unit": "kWh"}, B])
        fetch.return_value = response(a="12.345 kWh", b="12,345")
        await entry.runtime_data.async_refresh()
        for key in ("a", "b"):
            assert state(hass, entry, key).state == "12.345"


async def test_persist_format_before_first_poll_and_keep_it_after_reload(hass, api):
    with patch(FETCH, return_value=response(a="£999", b="9.87 kWh")) as fetch:
        await api(
            "create_source",
            **definition(
                entities=[{**A, "unit": "GBP", "state_class": "measurement"}, {**B, "unit": "kWh"}]
            ),
        )
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert [e["number_format"] for e in entry.data["entities"]] == ["decimal_dot"] * 2
        fetch.return_value = response(a="£1,049", b="12.345 kWh")
        await hass.config_entries.async_reload(entry.entry_id)
        await hass.async_block_till_done()
        assert state(hass, entry).state == "1049"
        assert state(hass, entry, "b").state == "12.345"
        assert state(hass, entry).attributes["state_class"] == "measurement"
        fetch.return_value = response(a="£999", b="9.87 kWh")
        await entry.runtime_data.async_refresh()
        assert state(hass, entry).state == "999"


@pytest.mark.parametrize("old_type", ["number", "text"])
async def test_ha_rename_and_unchanged_legacy_settings_survive_panel_edits(hass, api, old_type):
    legacy = {
        **A,
        "device_class": "temperature",
        "state_class": "measurement",
        "value_type": old_type,
    }
    with patch(FETCH, return_value=response(a=14, b=10)):
        entry = await setup(hass, entities=[legacy])
        hass.config_entries.async_update_entry(entry, title="Renamed by HA")
        config = await api("get_source", entry_id=entry.entry_id)
        assert config["source_name"] == "Renamed by HA"
        assert "device_class" not in state(hass, entry).attributes
        edited = definition(
            source_name=config["source_name"], entities=[{**legacy, "value_type": "number"}, B]
        )
        await api(
            "test_source",
            entry_id=entry.entry_id,
            source_type="json",
            entities=[legacy, B],
            url=URL,
        )
        await api("update_source", entry_id=entry.entry_id, **edited)
        assert entry.title == "Renamed by HA"
        assert entry.data["entities"][0]["device_class"] == "temperature"
        assert state(hass, entry, "b").state == "10"
        for action, kwargs in [
            ("create_source", {}),
            ("update_source", {"entry_id": entry.entry_id}),
        ]:
            error = await api(
                action,
                failure="invalid_unit",
                **kwargs,
                **definition(entities=[{**legacy, "name": "Changed"}]),
            )
            assert "Changed" in error and "°C" in error
        error = await api(
            "test_source",
            entry_id="missing",
            source_type="json",
            entities=[legacy],
            url=URL,
            failure="invalid_unit",
        )
        assert "First" in error
        await api(
            "update_source",
            entry_id=entry.entry_id,
            **definition(entities=[{**legacy, "unit": "°C"}, B]),
        )
        assert state(hass, entry).attributes["device_class"] == "temperature"


@pytest.mark.parametrize("repair", [True, False])
async def test_stale_draft_cannot_overwrite_a_rename_or_race_an_options_change(hass, api, repair):
    with patch(FETCH, return_value=response(a=1, b=2, c="9.87")) as fetch:
        entry = await setup(hass)
        params = {"entry_id": entry.entry_id}
        config = await api("get_source", **params)
        revision = config["base_revision"]
        assert revision and "base_revision" not in await api("export_source", **params)
        hass.config_entries.async_update_entry(entry, title="New name in HA")
        command = "repair_entity" if repair else "update_source"
        data = (
            {"entity_key": "a", "path": "/c"}
            if repair
            else definition(entities=[dict(A, path="/c"), B])
        )
        fetch.reset_mock()
        message = await api(
            command, **params, **data, base_revision=revision, failure="source_changed"
        )
        assert "Reopen" in message
        fetch.assert_not_called()
        config = await api("get_source", **params)

        async def change_while_testing(*args, **kwargs):
            hass.config_entries.async_update_entry(entry, title="Newer name in HA")
            return response(a=1, b=2, c="9.87")

        fetch.side_effect = change_while_testing
        await api(
            command,
            **params,
            **data,
            base_revision=config["base_revision"],
            failure="source_changed",
        )
        assert entry.title == "Newer name in HA"
        assert entry.data["entities"] == [A, B]
        fetch.side_effect = None
        config = await api("get_source", **params)
        await api(command, **params, **data, base_revision=config["base_revision"])
        if repair:
            assert entry.data["entities"][0]["number_format"] == "decimal_dot"


async def test_micro_sign_is_normalised_before_ha_validation(hass, api):
    with patch(FETCH, return_value=response(a="12 µg/m³")):
        row = {**A, "unit": "µg/m³", "device_class": "pm25"}
        await api("create_source", **definition(entities=[row]))
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert state(hass, entry).attributes["unit_of_measurement"] == "μg/m³"
        assert state(hass, entry).state == "12"


async def test_custom_settings_roundtrip_and_structured_errors(hass, api):
    row = {**A, "value_type": "binary", "on_words": ["Open now"], "off_words": ["Back later"]}
    date = {**B, "value_type": "date", "date_format": "day_first"}
    with patch(FETCH, return_value=response(a="Open now", b="25/12/2026")) as fetch:
        await api(
            "create_source",
            **definition(
                entities=[row, date], failure_mode="keep_last_reading", max_stale_minutes=3
            ),
        )
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert state(hass, entry, "a", "binary_sensor").state == "on"
        assert state(hass, entry, "b").state == "2026-12-25"
        exported = await api("export_source", entry_id=entry.entry_id)
        assert exported["entities"] == [row, date]
        assert exported["max_stale_minutes"] == 3
        fetch.return_value = response(a="Back later", b="26/12/2026")
        await entry.runtime_data.async_refresh()
        assert state(hass, entry, "a", "binary_sensor").state == "off"
        fetch.return_value = response(a="sold out")
        test = await api("test_source", url=URL, source_type="json", entities=[row, date])
        assert test["error_codes"] == {"a": "binary", "b": "missing_reading"}


async def test_rate_limit_throttles_manual_requests_then_recovers(hass, api, freezer):
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass, scan_interval=1)
        c = entry.runtime_data
        fetch.side_effect = WebDataConnectionError("HTTP 429", status=429, retry_after=600)
        await c.async_refresh()
        assert c.retry_at == c.last_checked + timedelta(minutes=10)
        before = fetch.call_count
        await api("refresh_source", entry_id=entry.entry_id, failure="retry_later")
        assert fetch.call_count == before
        freezer.tick(30)
        await c.async_refresh()
        assert c.update_interval == timedelta(seconds=570)
        freezer.tick(570)
        fetch.side_effect = WebDataConnectionError("HTTP 429", status=429)
        await c.async_refresh()
        assert c.update_interval == timedelta(minutes=4)
        freezer.tick(240)
        fetch.side_effect = None
        await c.async_refresh()
        assert (
            c.last_update_success
            and c.retry_at is None
            and c.update_interval == timedelta(minutes=1)
        )


@pytest.mark.parametrize("symbol,unit", [("$", "USD"), ("€", "EUR"), ("¥", "JPY"), ("", "kWh")])
async def test_learn_after_creation_and_reload(hass, symbol, unit):
    suffix = "" if symbol else " kWh"
    with patch(FETCH, return_value=response(a=symbol + "950" + suffix)) as fetch:
        entry = await setup(hass, entities=[dict(A, unit=unit)])
        fetch.return_value = response(a=symbol + "999.95" + suffix)
        await entry.runtime_data.async_refresh()
        assert entry.data["entities"][0]["number_format"] == "decimal_dot"
        fetch.return_value = response(a=symbol + "1,049" + suffix)
        await hass.config_entries.async_reload(entry.entry_id)
        assert state(hass, entry).state == "1049"


async def test_add_and_repair_while_sibling_broken(hass, api):
    with patch(FETCH, return_value=response(b=12, c="£1.50", d=11)):
        old = dict(A, device_class="temperature")
        entry = await setup(hass, entities=[old, B])
        extra = dict(B, key="c", path="/c", name="Price", unit="GBP")
        cfg = definition(entities=[old, B, extra])
        await api("update_source", entry_id=entry.entry_id, **cfg)
        assert state(hass, entry).state == "unavailable" and state(hass, entry, "c").state == "1.5"
        assert entry.data["entities"][2]["number_format"] == "decimal_dot"
        await api(
            "update_source",
            entry_id=entry.entry_id,
            failure="validation_failed",
            **dict(cfg, url=URL + "/other"),
        )
        await api("repair_entity", entry_id=entry.entry_id, entity_key="a", path="/d")
        assert state(hass, entry).state == "11"


async def test_conversion_options_in_live_preview_and_validation(hass, api):
    result = await api(
        "preview_value", entity=dict(A, decimals=2, number_index=1), value="Was 10, now 9.8765"
    )
    assert result["preview"] == "9.88"
    for row in [dict(A, pence=True), dict(A, decimals=2, value_type="text")]:
        await api("create_source", failure="settings", **definition(entities=[row]))


@pytest.mark.parametrize("offline", [False, True])
async def test_legacy_price_does_not_block_schedule_changes(hass, api, offline):
    legacy = dict(A, value_type="text", unit="GBP")
    edited = dict(legacy, value_type="number")
    with patch(FETCH, return_value=response(b=12)) as fetch:
        entry = await setup(hass, entities=[legacy, B])
        fetch.reset_mock()
        await api(
            "update_source",
            entry_id=entry.entry_id,
            save_unverified=offline,
            **definition(scan_interval=12, entities=[edited, B]),
        )
        assert fetch.call_count == 1
        assert entry.data["entities"][0]["value_type"] == "text"
        assert entry.runtime_data.update_interval == timedelta(minutes=12)
        await api(
            "update_source",
            entry_id=entry.entry_id,
            failure="validation_failed",
            **definition(entities=[dict(edited, path="/missing"), B]),
        )
        assert entry.data["entities"][0]["path"] == "/a"


async def test_count_rejects_text_only_conversions_before_fetch(api):
    with patch(FETCH) as fetch:
        for option in ({"number_index": 0}, {"pence": True, "unit": "GBP"}):
            row = dict(A, operation="count", **option)
            await api("create_source", failure="settings", **definition(entities=[row]))
        fetch.assert_not_called()


async def test_settings_only_edit_with_broken_reading(hass, api):
    with patch(FETCH, return_value=response(b=12)) as fetch:
        entry = await setup(hass)
        fetch.reset_mock()
        await api(
            "update_source", entry_id=entry.entry_id, **definition(scan_interval=12, headers={})
        )
        assert fetch.call_count == 1  # only the coordinator after reloading
        assert state(hass, entry).state == "unavailable" and state(hass, entry, "b").state == "12"
        assert entry.runtime_data.update_interval == timedelta(minutes=12)


async def test_long_pause_has_warning_and_manual_recovery(hass, api):
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass, scan_interval=1)
        c = entry.runtime_data
        fetch.side_effect = WebDataConnectionError("HTTP 429", status=429, retry_after=9999999)
        await c.async_refresh()
        assert c.update_interval == timedelta(days=1)
        issue_id = f"{entry.entry_id}_source_down"
        assert ir.async_get(hass).async_get_issue(DOMAIN, issue_id)
        # Only advance the cooldown check. Jumping HA's entire event loop
        # past the websocket heartbeat disconnects the test client.
        fetch.side_effect = None
        with patch("custom_components.web_data_assistant.management.dt_util") as clock:
            clock.utcnow.return_value = c.manual_retry_at + timedelta(seconds=1)
            await api("refresh_source", entry_id=entry.entry_id)
        assert c.retry_at is None and c.update_interval == timedelta(minutes=1)
        assert not ir.async_get(hass).async_get_issue(DOMAIN, issue_id)


@pytest.mark.parametrize("manual", [False, True])
async def test_edit_survives_background_learning(hass, api, manual):
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass)
        params = {"entry_id": entry.entry_id}
        config = await api("get_source", **params)
        fetch.return_value = response(a="1.25", b=2)
        await entry.runtime_data.async_refresh()
        fetch.return_value = response(a="1.25", b="2.25")
        await entry.runtime_data.async_refresh()
        assert entry.data["entities"][0]["number_format"] == "decimal_dot"
        rows = [dict(A), dict(B)]
        if manual:
            rows[0]["number_format"] = "decimal_comma"
            fetch.return_value = response(a="1,25", b="2.25")
        await api(
            "update_source",
            **params,
            base_revision=config["base_revision"],
            **definition(scan_interval=30, entities=rows),
        )
        assert entry.data["entities"][0]["number_format"] == (
            "decimal_comma" if manual else "decimal_dot"
        )
        assert entry.data["entities"][1]["number_format"] == "decimal_dot"
        assert entry.data["scan_interval"] == 30
        await api(
            "update_source",
            **params,
            base_revision=config["base_revision"],
            **definition(),
            failure="source_changed",
        )


async def test_moving_a_reading_does_not_inherit_the_previous_paths_format(hass, api):
    with patch(FETCH, return_value=response(a=1, b=2)) as fetch:
        entry = await setup(hass)
        params = {"entry_id": entry.entry_id}
        draft = await api("get_source", **params)
        fetch.return_value = response(a="1.25", b=2, c="2,50")
        await entry.runtime_data.async_refresh()
        assert entry.data["entities"][0]["number_format"] == "decimal_dot"
        await api(
            "update_source",
            **params,
            base_revision=draft["base_revision"],
            **definition(entities=[dict(A, path="/c"), B]),
        )
        assert entry.data["entities"][0]["number_format"] == "decimal_comma"
        assert state(hass, entry).state == "2.5"


async def test_migration_preserves_user_choices_and_skips_newer_versions(hass):
    from custom_components.web_data_assistant import async_migrate_entry

    rows = [
        {"selector": "b", "operation": "first", "include_hidden": False},
        {"selector": "b", "operation": "count"},
        {"selector": "input", "operation": "first", "attribute": "value"},
        {"selector": "script", "operation": "count", "embedded_path": ""},
        {"selector": "h1"},
    ]
    entry = MockConfigEntry(
        domain=DOMAIN,
        version=1,
        minor_version=1,
        data=definition(source_type="scrape", entities=rows),
    )
    entry.add_to_hass(hass)
    assert await async_migrate_entry(hass, entry)
    assert entry.minor_version == 2
    assert entry.data["entities"] == [rows[0], dict(rows[1], include_hidden=True), *rows[2:]]
    assert await async_migrate_entry(hass, entry)
    assert not await async_migrate_entry(hass, MockConfigEntry(domain=DOMAIN, version=2))


async def test_custom_label_policy_survives_reload_and_export(hass, api):
    row = dict(
        A,
        value_type="binary",
        word_match="contains",
        custom_words_only=True,
        on_words=["Open"],
        off_words=["Closed"],
    )
    with patch(FETCH, return_value=response(a="Closed on Mondays")) as fetch:
        await api("create_source", **definition(entities=[row]))
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert state(hass, entry, "a", "binary_sensor").state == "off"
        fetch.return_value = response(a="Open on Tuesdays")
        await hass.config_entries.async_reload(entry.entry_id)
        await hass.async_block_till_done()
        assert state(hass, entry, "a", "binary_sensor").state == "on"
        assert (await api("export_source", entry_id=entry.entry_id))["entities"] == [row]
