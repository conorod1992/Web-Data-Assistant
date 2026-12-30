"""Exercise form serialization through the same HTTP endpoints as HA Settings."""

from unittest.mock import patch

import pytest
import voluptuous as vol
from homeassistant.setup import async_setup_component

from custom_components.web_data_assistant.client import (
    WebDataConnectionError,
    WebDataRedirectAuthError,
    WebDataRedirectError,
    WebDataResponseError,
)
from custom_components.web_data_assistant.config_flow import WebDataAssistantConfigFlow
from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.models import FetchResponse
from custom_components.web_data_assistant.source import SOURCE_FIELDS

URL = "https://example.test/reading"
FETCH = "custom_components.web_data_assistant.client.WebDataClient.async_fetch"


@pytest.fixture
async def submit(hass, hass_client):
    """Begin with zero entries. Check the HTTP status before decoding a flow result."""
    assert not hass.config_entries.async_entries(DOMAIN)
    # pytest's aiohttp server freezes its router at client creation. Register the
    # static path here. The standalone smoke test also covers cold discovery.
    assert await async_setup_component(hass, DOMAIN, {})
    assert await async_setup_component(hass, "config", {})
    client = await hass_client()
    path = "/api/config/config_entries/flow"

    async def post(step, data, *, errors=None):
        nonlocal path
        response = await client.post(path, json=data)
        assert response.status == 200, await response.text()
        result = await response.json()
        assert result.get("step_id", result["type"]) == step
        if result["type"] == "form":
            assert (result["errors"] or {}) == (errors or {})
            assert isinstance(result["data_schema"], list)
            for field in result["data_schema"]:
                assert field["name"] and ("type" in field or "selector" in field), field
        return result

    start = await post("user", {"handler": DOMAIN})
    assert [field["name"] for field in start["data_schema"]] == ["source_name", "source_type"]
    path += "/" + start["flow_id"]
    return post


async def test_full_document_retries_and_posts_headers(hass, submit):
    """Malformed inputs redisplay a valid form. A good retry stores a single document."""
    simple = await submit("source", {"source_name": "  Station  ", "source_type": "json"})
    assert [f["name"] for f in simple["data_schema"]] == ["url", "connection_options"]
    with patch(FETCH) as fetch:
        advanced = await submit("connection", {"url": URL, "connection_options": True})
        fetch.assert_not_awaited()
    assert [f["name"] for f in advanced["data_schema"]] == [
        "url",
        "method",
        "headers",
        "payload",
        "verify_ssl",
    ]
    assert advanced["data_schema"][0]["description"]["suggested_value"] == URL
    for bad in ("[]", "{"):
        await submit(
            "connection", {"url": URL, "headers": bad}, errors={"headers": "invalid_headers"}
        )
    data = {"url": URL, "method": "POST", "payload": '{"q":1}', "headers": '{"X-Test":5}'}
    with patch(FETCH) as fetch:
        for status, error in [
            (401, "unauthorized"),
            (403, "forbidden"),
            (404, "not_found"),
            (429, "rate_limited"),
            (500, "cannot_connect"),
        ]:
            fetch.side_effect = WebDataConnectionError("private", status=status)
            retry = await submit("connection", data, errors={"base": error})
            shown = {f["name"]: f["description"]["suggested_value"] for f in retry["data_schema"]}
            assert shown == {**data, "verify_ssl": True}

        fetch.side_effect = WebDataRedirectAuthError("private", status=401)
        await submit("connection", data, errors={"base": "redirect_auth"})
        fetch.side_effect = WebDataRedirectError("blocked")
        await submit("connection", data, errors={"base": "unsafe_redirect"})
        fetch.side_effect = WebDataResponseError("invalid JSON")
        await submit("connection", data, errors={"base": "cannot_connect"})
        fetch.side_effect = None
        fetch.return_value = FetchResponse(200, "application/json", "{}", {})
        await submit("connection", data, errors={"base": "no_json_values"})
        fetch.return_value = FetchResponse(200, "application/json", '{"n":1}', {"n": 1})
        await submit("json_mode", data)
        assert fetch.await_args.kwargs["headers"] == {"X-Test": "5"}
        await submit("json_full", {"next_step_id": "json_full"})
        await submit("json_full", {"confirm": False})
        await submit("behaviour", {"confirm": True})
        await submit("create_entry", {"failure_mode": "keep_last"})
        await hass.async_block_till_done()
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    assert entry.title == "Station"
    assert entry.data["entities"] == [
        {"key": "full_response", "name": "Station", "path": "", "value_type": "json"}
    ]
    assert "max_stale_minutes" not in entry.data
    assert "connection_options" not in entry.data
    assert entry.data["payload"] == '{"q":1}'


async def test_choose_format_once_for_prices_and_keep_readings(hass, submit):
    await submit("source", {"source_name": "Store"})
    with patch(FETCH, return_value=FetchResponse(200, "text/html", "<p>£1,049</p>")):
        await submit("scrape_search", {"url": URL})
        step = await submit("scrape_value", {"search_text": "£1,049"})
        fmt = next(f for f in step["data_schema"] if f["name"] == "number_format")
        assert fmt["default"] == "decimal_dot"
        await submit(
            "behaviour", {"sensor_name": "Price", "unit": "GBP", "number_format": "decimal_dot"}
        )
        await submit("create_entry", {"failure_mode": "keep_last_reading", "max_stale_minutes": 15})
        await hass.async_block_till_done()
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    assert entry.data["entities"][0]["number_format"] == "decimal_dot"
    assert entry.data["entities"][0]["state_class"] == "measurement"
    assert entry.data["max_stale_minutes"] == 15


async def test_scrape_retry_disambiguation_and_duplicate(hass, submit):
    await submit("source", {"source_name": "Store"})
    html = "<div>In stock</div><div>In stock</div><p>£12.50</p>"
    with patch(FETCH, return_value=FetchResponse(200, "text/html", html)):
        await submit("scrape_search", {"url": URL})
        await submit("scrape_search", {"search_text": "absent"}, errors={"base": "text_not_found"})
        await submit("scrape_match", {"search_text": "  In stock  "})
        await submit("scrape_value", {"match": "1"})
        await submit(
            "scrape_value",
            {"sensor_name": "Stock", "unit": "kg"},
            errors={"unit": "invalid_number"},
        )
        await submit("scrape_search", {"sensor_name": " Stock ", "add_another": True})
        await submit("scrape_match", {"search_text": "In stock"})
        await submit("scrape_value", {"match": "1"})
        await submit("scrape_value", {"sensor_name": "Again"}, errors={"base": "duplicate_value"})
    assert not hass.config_entries.async_entries(DOMAIN)


async def test_connection_retry_does_not_replay_removed_headers_or_body(submit):
    await submit("source", {"source_name": "Station", "source_type": "json"})
    with patch(FETCH) as fetch:
        await submit(
            "source", {"url": "bad", "connection_options": True}, errors={"url": "invalid_url"}
        )
        await submit("connection", {"url": URL, "connection_options": True})
        fetch.assert_not_called()
        fetch.side_effect = WebDataConnectionError("private", status=401)
        retry = await submit(
            "connection",
            {
                "url": URL,
                "headers": '{"Authorization":"old"}',
                "method": "POST",
                "payload": "old body",
                "verify_ssl": False,
            },
            errors={"base": "unauthorized"},
        )
        shown = {f["name"]: f["description"]["suggested_value"] for f in retry["data_schema"]}
        assert shown["headers"] == '{"Authorization":"old"}'
        assert shown["payload"] == "old body" and shown["verify_ssl"] is False
        fetch.side_effect = None
        fetch.return_value = FetchResponse(200, "application/json", "1", 1)
        await submit("json_mode", {"url": URL + "/fixed"})
        assert fetch.await_args.kwargs == {
            "method": "GET",
            "headers": {},
            "payload": None,
            "verify_ssl": True,
            "parse_json": True,
        }


async def test_json_selection_name_collisions_and_type_inference(hass, submit):
    await submit("source", {"source_name": "  House  ", "source_type": "json"})
    values = {"air-now": False, "air_now": "fine", "air now": 0}
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", values)):
        await submit("json_mode", {"url": URL})
        await submit("json_values", {"next_step_id": "json_values"})
        await submit("json_values", {"selected_values": []}, errors={"base": "select_value"})
        await submit("behaviour", {"selected_values": ["/" + name for name in values]})
        await submit("create_entry", {"scan_interval": 1440, "failure_mode": "unavailable"})
        await hass.async_block_till_done()
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    assert [(row["key"], row["value_type"]) for row in entry.data["entities"]] == [
        ("air_now", "boolean"),
        ("air_now_2", "text"),
        ("air_now_3", "number"),
    ]


async def test_json_setup_limits_and_long_keys_remain_editable(hass, submit):
    await submit("source", {"source_name": "Station", "source_type": "json"})
    prefix = "weather" * 25
    values = {prefix + str(i): i for i in range(101)}
    paths = ["/" + name for name in values]
    with patch(FETCH, return_value=FetchResponse(200, "application/json", "", values)):
        await submit("json_mode", {"url": URL})
        await submit("json_values", {"next_step_id": "json_values"})
        retry = await submit(
            "json_values", {"selected_values": paths}, errors={"base": "too_many_readings"}
        )
        assert retry["data_schema"][0]["description"]["suggested_value"] == paths
        await submit("behaviour", {"selected_values": paths[:100]})
        await submit("create_entry", {"scan_interval": 60, "failure_mode": "unavailable"})
        await hass.async_block_till_done()
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    rows = SOURCE_FIELDS["entities"](entry.data["entities"])
    assert [row["path"] for row in rows] == paths[:100]
    assert len({row["key"] for row in rows}) == 100
    assert all(len(row["name"]) <= 150 and len(row["key"]) <= 150 for row in rows)


async def test_last_page_sensor_finishes_at_the_editor_limit(hass):
    flow = WebDataAssistantConfigFlow()
    flow.hass = hass
    flow._source = {"source_name": "Prices", "entities": [{"key": str(i)} for i in range(99)]}
    flow._response_text = "<p>Example</p>"
    form = await flow.async_step_scrape_search({"search_text": "Example"})
    assert "add_another" not in form["data_schema"].schema
    result = await flow.async_step_scrape_value({"sensor_name": "Final", "add_another": True})
    assert result["step_id"] == "behaviour"
    assert len(flow._source["entities"]) == 100


async def test_stale_wizard_steps_and_invalid_selection_recover(hass):
    """Lost transient data must lead back to a usable step without persisting a source."""
    flow = WebDataAssistantConfigFlow()
    flow.hass = hass
    assert (await flow.async_step_scrape_value())["step_id"] == "scrape_search"
    assert (await flow.async_step_scrape_search({"search_text": "foo"}))["step_id"] == "source"
    assert (await flow.async_step_scrape_match({"match": "-1"}))["step_id"] == "scrape_match"
    result = await flow.async_step_json_values({"selected_values": ["/no-longer-present"]})
    assert result["errors"] == {"base": "select_value"}
    assert flow._parse_headers({"Test": 42}) == {"Test": "42"}


async def test_whitespace_and_length_limits_for_setup_fields(hass):
    """Serialization must preserve server-side trimming and length checks."""
    assert await async_setup_component(hass, DOMAIN, {})
    flow = WebDataAssistantConfigFlow()
    flow.hass = hass
    flow._source = {"source_name": "Station"}
    flow._response_text = "<p>Temp</p>"
    details = await flow.async_step_scrape_search({"search_text": "Temp"})
    for result, name, limit in [
        (await flow.async_step_user(), "source_name", 100),
        (await flow.async_step_scrape_search(), "search_text", 500),
        (details, "sensor_name", 100),
    ]:
        schema = result["data_schema"]
        assert schema({name: " x "})[name] == "x"
        assert schema({name: "  " + "x" * limit + "  "})[name] == "x" * limit
        for value in ("  ", "x" * (limit + 1)):
            with pytest.raises(vol.Invalid):
                schema({name: value})
    invalid = await flow.async_step_scrape_value({"sensor_name": "\t"})
    assert invalid["errors"] == {"sensor_name": "required"}
