"""Regression tests at the Home Assistant boundary."""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.web_data_assistant.client import WebDataConnectionError
from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.diagnostics import (
    async_get_config_entry_diagnostics,
)
from custom_components.web_data_assistant.models import FetchResponse

FETCH = "custom_components.web_data_assistant.client.WebDataClient.async_fetch"
TEMP = {
    "key": "temp",
    "name": "Weather",
    "path": "/temp",
    "value_type": "number",
    "unit": "°C",
    "device_class": "temperature",
    "state_class": "measurement",
}


def response(temp="14.6 °C", **extra):
    return FetchResponse(200, "application/json", "{}", {"temp": temp, **extra})


def source(**options):
    return dict(
        {
            "source_name": "Station",
            "source_type": "json",
            "url": "https://example.test/secret-path?secret-query",
            "entities": [TEMP],
            "failure_mode": "keep_last",
        },
        **options,
    )


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, title="Station", data=source(**options))
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def call(client, i, command, **fields):
    await client.send_json({"id": i, "type": f"{DOMAIN}/{command}", **fields})
    return await client.receive_json()


def entity_id(hass, entry, platform="sensor"):
    return er.async_get(hass).async_get_entity_id(platform, DOMAIN, f"{entry.entry_id}_temp")


async def test_bad_reading_never_freezes_and_repairs_clear(hass):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        eid = entity_id(hass, entry)
        issue = f"{entry.entry_id}_extraction_failed"
        assert hass.states.get(eid).state == "14.6"
        fetch.return_value = response("N/A")
        await entry.runtime_data.async_refresh()
        assert hass.states.get(eid).state == "unavailable"
        assert entry.runtime_data.last_update_success
        assert not ir.async_get(hass).async_get_issue(DOMAIN, issue)
        await entry.runtime_data.async_refresh()
        assert ir.async_get(hass).async_get_issue(DOMAIN, issue)
        fetch.return_value = response("1,234.5")
        await entry.runtime_data.async_refresh()
        assert hass.states.get(eid).state == "1234.5"
        assert not ir.async_get(hass).async_get_issue(DOMAIN, issue)
        fetch.side_effect = WebDataConnectionError("Source returned HTTP 401")
        issue = f"{entry.entry_id}_source_down"
        for attempt in range(3):
            await entry.runtime_data.async_refresh()
            assert bool(ir.async_get(hass).async_get_issue(DOMAIN, issue)) == (attempt == 2)
        fetch.side_effect = None
        await entry.runtime_data.async_refresh()
        assert not ir.async_get(hass).async_get_issue(DOMAIN, issue)


async def test_identical_polls_and_304_do_not_trigger_state_changes(hass):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        eid = entity_id(hass, entry)
        before = hass.states.get(eid)
        first = entry.runtime_data.last_successful_update
        checked = entry.runtime_data.last_checked
        await entry.runtime_data.async_refresh()
        fetch.return_value = FetchResponse(304, "", "", not_modified=True)
        await entry.runtime_data.async_refresh()
        assert hass.states.get(eid) is before
        assert entry.runtime_data.last_successful_update > first
        assert entry.runtime_data.last_checked > checked
        assert "last_checked" not in before.attributes
        assert "last_successful_update" not in before.attributes


async def test_second_manual_refresh_waits_for_real_result(hass, hass_ws_client):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        client = await hass_ws_client(hass)
        for i in (1, 2):
            fetch.return_value = response(i + 10)
            msg = await call(client, i, "refresh_source", entry_id=entry.entry_id)
            assert msg["success"]
            assert msg["result"]["sensors"][0]["entity_id"] == entity_id(hass, entry)
            assert hass.states.get(entity_id(hass, entry)).state == str(i + 10)
        assert fetch.await_count == 3


async def test_clear_age_overrides_original_entry_data(hass, hass_ws_client):
    with patch(FETCH, new=AsyncMock(return_value=response())):
        entry = await setup(hass, max_stale_minutes=15)
        result = await hass.config_entries.options.async_init(entry.entry_id)
        await hass.config_entries.options.async_configure(
            result["flow_id"], {"scan_interval": 10, "failure_mode": "keep_last"}
        )
        await hass.async_block_till_done()
        client = await hass_ws_client(hass)
        msg = await call(client, 1, "list_sources")
        assert msg["result"]["sources"][0]["max_stale_minutes"] is None
        assert entry.options["max_stale_minutes"] is None


async def test_offline_edit_removes_vanished_path_and_keeps_structural_validation(
    hass, hass_ws_client
):
    broken = dict(TEMP, attributes={"old": "/gone"})
    with patch(
        FETCH, new=AsyncMock(side_effect=WebDataConnectionError("Source returned HTTP 401"))
    ) as fetch:
        entry = await setup(hass, entities=[broken])
        client = await hass_ws_client(hass)
        orig_id = entity_id(hass, entry)
        draft = source(url="https://example.test/fixed", entry_id=entry.entry_id)
        failure = await call(client, 1, "update_source", **draft)
        assert not failure["success"]
        draft["save_unverified"] = True
        bad = await call(client, 2, "update_source", **dict(draft, entities=[dict(TEMP, unit="W")]))
        assert not bad["success"]
        assert entry.data["entities"] == [broken]
        saved = await call(client, 3, "update_source", **draft)
        assert saved["success"], saved
        assert entry.data["url"] == draft["url"]
        assert "attributes" not in entry.data["entities"][0]
        assert entity_id(hass, entry) == orig_id
        assert fetch.await_count == 3  # setup, failed verification, reload


async def test_changing_platform_removes_previous_registry_entry(hass, hass_ws_client):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        client = await hass_ws_client(hass)
        fetch.return_value = response(True)
        draft = source(
            entities=[{"key": "temp", "name": "Open", "value_type": "binary", "path": "/temp"}]
        )
        msg = await call(client, 1, "update_source", entry_id=entry.entry_id, **draft)
        assert msg["success"], msg
        assert entity_id(hass, entry) is None
        assert hass.states.get(entity_id(hass, entry, "binary_sensor")).state == "on"


async def test_recipe_round_trip_excludes_transport_and_identity(hass, hass_ws_client):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(
            hass,
            headers={"X-Key": "secret-header"},
            method="POST",
            payload="secret-body",
            verify_ssl=False,
        )
        client = await hass_ws_client(hass)
        diagnostics = await async_get_config_entry_diagnostics(hass, entry)
        cards = await call(client, 1, "list_sources")
        exported = await call(client, 2, "export_source", entry_id=entry.entry_id)
        assert exported["success"], exported
        recipe = exported["result"]
        assert "secret" not in str([recipe, cards, diagnostics])
        assert recipe["entities"] == [dict(TEMP, number_format="decimal_dot")]
        assert not {"url", "entry_id", "verify_ssl", "headers", "payload"}.intersection(recipe)
        imported = await call(client, 3, "import_source", recipe=recipe)
        assert imported["success"], imported
        assert imported["result"]["url"] == ""
        assert imported["result"]["verify_ssl"]
        for i, key in enumerate(("url", "headers", "entry_id", "payload", "verify_ssl"), 4):
            rejected = await call(client, i, "import_source", recipe={**recipe, key: "blocked"})
            assert not rejected["success"]
        assert len(hass.config_entries.async_entries(DOMAIN)) == 1
        fetch.assert_awaited_once()


@pytest.mark.parametrize(
    ("command", "args"),
    [
        ("discover_page_data", {"url": "https://example.test"}),
        ("test_source", {"source_type": "json", "url": "https://example.test", "entities": [TEMP]}),
        ("preview_value", {"entity": TEMP, "value": "14.6 °C"}),
        ("export_source", {"entry_id": "entry"}),
        (
            "import_source",
            {
                "recipe": {
                    "version": 1,
                    "source_type": "json",
                    "source_name": "Test",
                    "entities": [TEMP],
                    "method": "GET",
                    "body_format": "auto",
                    "scan_interval": 5,
                    "failure_mode": "unavailable",
                    "max_stale_minutes": None,
                    "long_text_policy": "truncate",
                }
            },
        ),
    ],
)
async def test_new_commands_are_admin_only(
    hass, hass_ws_client, hass_read_only_access_token, command, args
):
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass, hass_read_only_access_token)
    with patch(FETCH, new=AsyncMock()) as fetch:
        message = await call(client, 1, command, **args)
        assert message["error"]["code"] == "unauthorized", message
        fetch.assert_not_awaited()


async def test_preview_validation_and_runtime_use_same_conversion(hass, hass_ws_client):
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    with patch(FETCH, new=AsyncMock(return_value=response("14,6 °C"))) as fetch:
        preview = await call(client, 1, "preview_value", entity=TEMP, value="14,6 °C")
        assert preview["result"]["preview"] == "14.6"
        fetch.assert_not_awaited()
        test = await call(
            client,
            2,
            "test_source",
            source_type="json",
            url="https://example.test",
            entities=[TEMP],
        )
        assert test["result"] == {"values": {"temp": "14.6"}, "errors": {}}
        fetch.return_value = response("N/A")
        invalid = await call(client, 3, "create_source", **source())
        assert not invalid["success"]
        assert not hass.config_entries.async_entries(DOMAIN)
        bad_meta = await call(client, 4, "create_source", **source(entities=[dict(TEMP, unit="")]))
        assert not bad_meta["success"]
        assert fetch.await_count == 2


async def test_manual_refresh_does_not_race_an_edit(hass, hass_ws_client):
    """WebSocket changes cannot overlap a source reload or silently drop a click."""
    started, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args, **kwargs):
        started.set()
        await release.wait()
        return response()

    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        first = await hass_ws_client(hass)
        second = await hass_ws_client(hass)
        fetch.side_effect = delayed
        task = asyncio.create_task(call(first, 1, "refresh_source", entry_id=entry.entry_id))
        try:
            async with asyncio.timeout(5):
                await started.wait()
                result = await call(second, 1, "delete_source", entry_id=entry.entry_id)
            assert result["error"]["code"] == "busy"
            assert hass.config_entries.async_get_entry(entry.entry_id) is entry
        finally:
            release.set()
            result = await task
        assert result["success"]
        assert (await call(second, 2, "refresh_source", entry_id=entry.entry_id))["success"]


async def test_date_rollover_invalidates_conditional_headers(hass):
    day1 = "https://example.test/2026-12-31"
    day2 = "https://example.test/2027-01-01"
    sample = response()
    sample.etag = '"yesterday"'
    sample.last_modified = "Thu, 31 Dec 2026 10:00:00 GMT"
    with (
        patch(FETCH, new=AsyncMock(return_value=sample)) as fetch,
        patch(
            "custom_components.web_data_assistant.coordinator.dated_url",
            side_effect=[day1, day1, day2],
        ),
    ):
        entry = await setup(hass, url="https://example.test/{today}")
        await entry.runtime_data.async_refresh()
        assert fetch.await_args.kwargs["etag"] == sample.etag
        assert fetch.await_args.kwargs["last_modified"] == sample.last_modified
        await entry.runtime_data.async_refresh()
        assert fetch.await_args.args[0] == day2
        assert fetch.await_args.kwargs["etag"] is None
        assert fetch.await_args.kwargs["last_modified"] is None


async def test_preview_bounds_object_and_scalar_discovery(hass, hass_ws_client):
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    large = {str(i): {"reading": i, "rows": [i]} for i in range(6000)}
    with patch(
        FETCH, new=AsyncMock(return_value=FetchResponse(200, "application/json", "", large))
    ):
        msg = await call(client, 1, "preview_json", url="https://example.test/data")
    assert msg["success"]
    preview = msg["result"]
    assert preview["truncated"]
    assert len(preview["values"]) == 250
    assert len(preview["root_fields"]) == 250
    assert preview["object_nodes"][0]["truncated"]
    assert sum(len(node["fields"]) for node in preview["object_nodes"]) <= 1000
    assert len(preview["arrays"]) <= 100


@pytest.mark.parametrize(
    ("code", "reason"), [(401, "unauthorized"), (403, "forbidden"), (404, "not_found")]
)
async def test_native_flow_explains_http_errors(hass, code, reason):
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    await hass.config_entries.flow.async_configure(
        flow["flow_id"], {"source_name": "Station", "source_type": "json"}
    )
    with patch(FETCH, new=AsyncMock(side_effect=WebDataConnectionError("Error", status=code))):
        form = await hass.config_entries.flow.async_configure(
            flow["flow_id"], {"url": "https://example.test"}
        )
    assert form["step_id"] == "source"
    assert form["errors"] == {"base": reason}


@pytest.mark.parametrize(
    "entity",
    [
        dict(TEMP, path="/bad~2path"),
        dict(TEMP, path="bad-non-pointer"),
        dict(TEMP, optional_attributes=["unknown"]),
        dict(TEMP, device_class="timestamp"),
        dict(TEMP, unit=""),
        dict(TEMP, value_type="binary", unit="°C"),
        dict(TEMP, state_class="total_increasing"),
        dict(TEMP, operation="first", filter_path="/name"),
        dict(TEMP, operation="count", item_path="/temp"),
        dict(TEMP, filter_value="Dublin", filter_path="/name"),
    ],
)
async def test_offline_edits_cannot_bypass_configuration_checks(hass, hass_ws_client, entity):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(hass)
        client = await hass_ws_client(hass)
        msg = await call(
            client,
            1,
            "update_source",
            entry_id=entry.entry_id,
            save_unverified=True,
            **source(entities=[entity]),
        )
        assert not msg["success"], msg
        assert entry.data["entities"] == [dict(TEMP, number_format="decimal_dot")]
        fetch.assert_awaited_once()


async def test_diagnostic_entity_keeps_errors_available_without_exposing_extractions(
    hass, hass_ws_client
):
    with patch(FETCH, new=AsyncMock(return_value=response())) as fetch:
        entry = await setup(
            hass,
            failure_mode="unavailable",
            entities=[dict(TEMP, attributes={"station": "/secret-field"})],
        )
        client = await hass_ws_client(hass)
        card = (await call(client, 1, "list_sources"))["result"]["sources"][0]
        status = card["status_entity_id"]
        reading = entity_id(hass, entry)
        assert hass.states.get(reading).state == "unavailable"
        diag = hass.states.get(status)
        assert diag.state == "extraction_error"
        assert diag.attributes["extraction_error"]
        assert diag.attributes["affected_sensors"] == ["Weather"]
        assert "secret" not in str(diag)
        fetch.side_effect = WebDataConnectionError("Source returned HTTP 401")
        await entry.runtime_data.async_refresh()
        diag = hass.states.get(status)
        assert diag.state == "source_error"
        assert "401" in diag.attributes["source_error"]
        assert "extraction_error" not in diag.attributes
        fetch.side_effect = WebDataConnectionError("Source returned HTTP 404")
        await entry.runtime_data.async_refresh()
        diag = hass.states.get(status)
        assert "404" in diag.attributes["source_error"]
        await entry.runtime_data.async_refresh()
        assert hass.states.get(status) is diag
        fetch.side_effect = None
        fetch.return_value = response(**{"secret-field": "Dublin"})
        await entry.runtime_data.async_refresh()
        diag = hass.states.get(status)
        assert diag.state == "ok"
        assert "source_error" not in diag.attributes
        assert hass.states.get(reading).state == "14.6"
        await entry.runtime_data.async_refresh()
        assert hass.states.get(status) is diag
        assert fetch.await_count == 6
