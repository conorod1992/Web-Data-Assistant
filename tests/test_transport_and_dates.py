"""Verify body formats, encodings, date tokens and failure explanations over HTTP."""

from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest
from aiohttp import web

from custom_components.web_data_assistant.client import (
    WebDataClient,
    WebDataConnectionError,
    WebDataResponseError,
    dated_url,
    request_headers_for,
)
from custom_components.web_data_assistant.urls import display_origin


@pytest.mark.parametrize(
    ("fmt", "payload", "mime"),
    [
        ("auto", '{"query":42}', "application/json"),
        ("json", "[1,2,3]", "application/json"),
        ("form", "name=John+Doe", "application/x-www-form-urlencoded"),
        ("text", '{"plain":true}', "text/plain"),
        ("custom", "<a/>", "application/xml"),
    ],
)
async def test_post_mime(hass, aiohttp_server, socket_enabled, fmt, payload, mime):
    seen = []

    async def handler(request):
        seen.append((request.content_type, await request.text()))
        return web.Response(body=b'\xef\xbb\xbf{"ok":true}', content_type="application/json")

    app = web.Application()
    app.router.add_post("/", handler)
    server = await aiohttp_server(app)
    result = await WebDataClient(hass).async_fetch(
        str(server.make_url("/")),
        method="POST",
        payload=payload,
        body_format=fmt,
        headers={"content-type": mime} if fmt == "custom" else {},
        parse_json=True,
    )
    assert seen == [(mime, payload)]
    assert result.json_data == {"ok": True}


@pytest.mark.parametrize(
    "meta",
    [
        '<meta charset="windows-1252">',
        '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">',
    ],
)
async def test_html_declared_encoding(hass, aiohttp_server, socket_enabled, meta):
    async def handler(request):
        return web.Response(
            body=(meta + "<p>£12 °C Café</p>").encode("cp1252"), content_type="text/html"
        )

    app = web.Application()
    app.router.add_get("/", handler)
    server = await aiohttp_server(app)
    result = await WebDataClient(hass).async_fetch(str(server.make_url("/")))
    assert "£12 °C Café" in result.text


@pytest.mark.parametrize(("code", "hint"), [(401, "API key"), (403, "block"), (404, "moved")])
async def test_actionable_safe_error(hass, aiohttp_server, socket_enabled, code, hint):
    async def handler(request):
        return web.Response(status=code, text="hidden")

    app = web.Application()
    app.router.add_get("/secret", handler)
    server = await aiohttp_server(app)
    with pytest.raises(WebDataConnectionError, match=hint) as exc:
        await WebDataClient(hass).async_fetch(str(server.make_url("/secret")))
    assert "secret" not in str(exc.value)
    assert "hidden" not in str(exc.value)


async def test_invalid_json_never_sent(hass):
    with pytest.raises(WebDataResponseError, match="valid JSON"):
        await WebDataClient(hass).async_fetch(
            "https://example.test", method="POST", body_format="json", payload="bad"
        )


def test_date_tokens_use_local_day_and_never_evaluate_code():
    when = datetime(2026, 12, 31, 23, 55, tzinfo=ZoneInfo("America/New_York"))
    with patch("custom_components.web_data_assistant.client.dt_util.now", return_value=when):
        assert dated_url("https://example.test/{yyyy}/{mm}/{dd}?date={today}&x={unknown}") == (
            "https://example.test/2026/12/31?date=2026-12-31&x={unknown}"
        )


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("https://login:key@host.test:9443/key/in/path?query#fragment", "https://host.test:9443"),
        ("http://[::1]:8000/private", "http://[::1]:8000"),
        ("https://host.test\\private", ""),
        ("https://host.test:invalid/key", ""),
        ("https://host.test/\nsecret", ""),
        ("http://[bad", ""),
    ],
)
def test_origin_only(address, expected):
    assert display_origin(address) == expected


@pytest.mark.parametrize(
    "headers",
    [
        {"X-Key": "abc\r\nOther: value"},
        {"X-Key": "abc\x01secret"},
        {"X-Key": "first", "x-key": "second"},
        {"Content-Length": "3"},
        {"Transfer-Encoding": "chunked"},
    ],
)
def test_bad_request_headers_are_rejected_without_echoing_values(headers):
    with pytest.raises(WebDataResponseError) as err:
        request_headers_for("POST", headers, "{}", "auto")
    assert "secret" not in str(err.value)
