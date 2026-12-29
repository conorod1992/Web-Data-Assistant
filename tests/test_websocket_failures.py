"""Verify error envelopes, retry safety and read-only previews via HA WebSocket."""

from itertools import count
from unittest.mock import patch

import pytest
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.web_data_assistant.client import WebDataConnectionError
from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.models import FetchResponse

URL = "https://example.test/hidden-path?query-key"
ENTITY = {"key": "amount", "name": "Amount", "path": "/value", "value_type": "number"}
DRAFT = {"source_name": "Source", "source_type": "json", "url": URL, "entities": [ENTITY]}
FETCH = "custom_components.web_data_assistant.client.WebDataClient.async_fetch"
PAGE = FetchResponse(
    200,
    "text/html",
    '<p id="cost">£15</p><input type="password" value="sensitive">'
    '<script type="application/json">{"town":"Dublin"}</script>',
)
JSON = FetchResponse(200, "application/json", '{"value":1}', {"value": 1})


@pytest.fixture
async def api(hass, hass_ws_client):
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    ids = count(1)

    async def command(action, *, error=None, **data):
        request_id = next(ids)
        await client.send_json({"id": request_id, "type": f"{DOMAIN}/{action}", **data})
        reply = await client.receive_json()
        assert reply["id"] == request_id
        if error:
            assert not reply["success"] and reply["error"]["code"] == error, reply
            return reply["error"]["message"]
        assert reply["success"], reply
        return reply["result"]

    return command


@pytest.mark.parametrize(
    ("command", "options", "error"),
    [
        ("preview_json", {}, "fetch_failed"),
        ("preview_html", {}, "fetch_failed"),
        ("search_html", {"search_text": "price"}, "fetch_failed"),
        ("test_html_selector", {"selector": "#cost"}, "fetch_failed"),
        ("discover_page_data", {}, "discovery_failed"),
        ("test_source", {"source_type": "json", "entities": [ENTITY]}, "test_failed"),
    ],
)
async def test_offline_preview_allows_retry(hass, api, command, options, error):
    with patch(FETCH, side_effect=WebDataConnectionError("Offline")):
        message = await api(command, url=URL, **options, error=error)
    assert message == "Offline"
    assert not hass.config_entries.async_entries(DOMAIN)


@pytest.mark.parametrize(
    ("command", "helper", "data", "error"),
    [
        ("preview_html", "build_html_preview", {}, "preview_failed"),
        ("search_html", "find_html_text_matches", {"search_text": "cost"}, "search_failed"),
    ],
)
async def test_unparseable_page_returns_a_local_error(api, command, helper, data, error):
    with (
        patch(FETCH, return_value=PAGE),
        patch(
            f"custom_components.web_data_assistant.websocket.{helper}",
            side_effect=ValueError("Invalid markup"),
        ),
    ):
        assert await api(command, url=URL, **data, error=error) == "Invalid markup"


async def test_preview_and_page_discovery_only_return_expected_data(api):
    with patch(FETCH, return_value=PAGE):
        preview = await api("preview_html", url=URL)
        assert "hidden-path" not in preview["html"] and "<script" not in preview["html"]
        assert any(
            row["selector"] == "#cost" and row["text"] == "£15"
            for row in preview["elements"].values()
        )
        result = await api("discover_page_data", url=URL)
    (match,) = result["matches"]
    assert match["embedded_path"] == "/town" and match["text"] == "Dublin"


async def test_preview_bounds_root_scalars_arrays_and_oversize_fields(api):
    document = {"a" * 2001: [], "empty": [], "rows": [{"n": i} for i in range(220)]}
    with patch(FETCH) as fetch:
        fetch.return_value = FetchResponse(200, "application/json", "1", 1)
        scalar = await api("preview_json", url=URL)
        assert scalar["object_nodes"] == [] and scalar["values"][0]["path"] == ""
        fetch.return_value = FetchResponse(200, "application/json", "", document)
        result = await api("preview_json", url=URL)
    assert result["arrays"] == [
        {"path": "/rows", "length": 220, "fields": ["n"]},
        {"path": "/empty", "length": 0, "fields": []},
    ]
    assert len(result["object_nodes"]) == 200 and result["object_nodes"][0]["truncated"]
    assert [f["name"] for f in result["root_fields"]] == ["empty", "rows"]


async def test_visual_filters_do_not_use_abbreviated_or_normalised_values(api):
    row = {
        "name": "Dublin",
        "id": 123,
        "blank": "",
        "text": "Dublin  Airport",
        "long": "x" * 1000 + "private tail",
        "bool": True,
        "temp": 14.6,
        "absent": None,
    }
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", [row])):
        result = await api("preview_json", url=URL)
    assert [r["path"] for r in result["values"] if r["filterable"]] == ["/0/name", "/0/id"]
    assert "private tail" not in str(result)


async def test_invalid_preview_and_aborted_creation_do_not_create_entries(hass, api):
    with patch(FETCH, return_value=JSON) as fetch:
        message = await api("preview_value", entity=ENTITY, value="N/A", error="invalid_value")
        assert "finite number" in message
        fetch.assert_not_called()
        with patch.object(hass.config_entries.flow, "async_init", return_value={"type": "abort"}):
            await api("create_source", **DRAFT, error="create_failed")
    assert not hass.config_entries.async_entries(DOMAIN)


async def test_missing_entry_rejected_before_fetch_for_every_mutation(api):
    with patch(FETCH) as fetch:
        for action, data in [
            ("get_source", {}),
            ("export_source", {}),
            ("refresh_source", {}),
            ("repair_entity", {"entity_key": "amount"}),
            ("update_source", DRAFT),
            ("delete_source", {}),
        ]:
            await api(action, entry_id="removed", **data, error="not_found")
        fetch.assert_not_called()


async def test_unloaded_entries_and_invalid_imports_never_contact_a_url(hass, api):
    entry = MockConfigEntry(domain=DOMAIN, title="Example", data=DRAFT)
    entry.add_to_hass(hass)
    with patch(FETCH) as fetch:
        (source,) = (await api("list_sources"))["sources"]
        assert not source["source_available"] and source["last_successful_update"] is None
        assert source["last_checked"] is None
        assert "hidden-path" not in str(source)
        recipe = await api("export_source", entry_id=entry.entry_id)
        recipe["entities"][0]["path"] = "not-a-pointer"
        message = await api("import_source", recipe=recipe, error="invalid_recipe")
        assert "JSON pointers" in message
        fetch.assert_not_called()
    assert hass.config_entries.async_entries(DOMAIN) == [entry]


@pytest.mark.parametrize(
    ("kind", "selection", "target", "repairable"),
    [
        ("json", {"path": "/missing"}, "State path: /missing", True),
        ("json", {"path": "/missing", "operation": "first"}, "State path: /missing", False),
        ("json", {"attributes": {"rain": "/rain"}}, "Attribute rain: /rain", False),
        ("scrape", {"selector": "main"}, "Selector: main · match 0", True),
        (
            "scrape",
            {"selector": "script", "embedded_path": "/absent"},
            "Selector: script · match 0",
            False,
        ),
    ],
)
async def test_repair_eligibility_and_bad_replacements(
    hass, api, kind, selection, target, repairable
):
    data = {**DRAFT, "source_type": kind, "entities": [{"key": "x", "name": "X", **selection}]}
    entry = MockConfigEntry(domain=DOMAIN, title="Example", data=data)
    entry.add_to_hass(hass)
    with patch(FETCH, return_value=JSON if kind == "json" else PAGE) as fetch:
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        (source,) = (await api("list_sources"))["sources"]
        (issue,) = source["extraction_issues"]
        assert issue["target"] == target and issue["repairable"] is repairable
        fetch.reset_mock()
        await api("repair_entity", entry_id=entry.entry_id, entity_key="gone", error="not_found")
        request = {"entry_id": entry.entry_id, "entity_key": "x"}
        await api(
            "repair_entity",
            **request,
            error="invalid_replacement" if repairable else "not_repairable",
        )
        if kind == "json" and repairable:
            await api(
                "repair_entity",
                **request,
                path="/value",
                expected_match_count=1,
                error="invalid_replacement",
            )
        fetch.assert_not_called()
        assert dict(entry.data) == data


async def test_failed_reload_removes_only_new_registry_rows(hass, api):
    registry = er.async_get(hass)
    with patch(FETCH, return_value=JSON):
        created = await api("create_source", **DRAFT)
        await hass.async_block_till_done()
    entry = hass.config_entries.async_get_entry(created["entry_id"])
    original = {
        row.entity_id for row in er.async_entries_for_config_entry(registry, entry.entry_id)
    }
    reload = hass.config_entries.async_reload
    attempts = []

    async def partial_reload(entry_id):
        attempts.append(entry_id)
        if len(attempts) == 1:
            registry.async_get_or_create("sensor", DOMAIN, f"{entry_id}_extra", config_entry=entry)
            return False
        return await reload(entry_id)

    changed = {**DRAFT, "entities": [ENTITY, {**ENTITY, "name": "Extra", "key": "extra"}]}
    with (
        patch(FETCH, return_value=JSON),
        patch.object(hass.config_entries, "async_reload", side_effect=partial_reload),
    ):
        message = await api("update_source", **created, **changed, error="reload_failed")
        await hass.async_block_till_done()
    assert "restored" in message and attempts == [entry.entry_id, entry.entry_id]
    assert original == {
        row.entity_id for row in er.async_entries_for_config_entry(registry, entry.entry_id)
    }
    assert [row["key"] for row in entry.data["entities"]] == ["amount"]


async def test_edit_can_drop_a_row_already_removed_from_registry(hass, api):
    with patch(FETCH, return_value=JSON):
        created = await api("create_source", **DRAFT)
        await hass.async_block_till_done()
        entry_id = created["entry_id"]
        assert await hass.config_entries.async_unload(entry_id)
        registry = er.async_get(hass)
        previous = registry.async_get_entity_id("sensor", DOMAIN, f"{entry_id}_amount")
        registry.async_remove(previous)
        await hass.async_block_till_done()
        changed = {**DRAFT, "entities": [{**ENTITY, "key": "replacement"}]}
        await api("update_source", **created, **changed)
        await hass.async_block_till_done()
    assert registry.async_get_entity_id("sensor", DOMAIN, f"{entry_id}_replacement")
    assert registry.async_get_entity_id("sensor", DOMAIN, f"{entry_id}_amount") is None
