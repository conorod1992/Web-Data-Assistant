"""Check actual HTTP boundaries on isolated loopback origins."""

from datetime import UTC, datetime

import pytest
from aiohttp import web
from yarl import URL

from custom_components.web_data_assistant.client import (
    WebDataClient,
    WebDataConnectionError,
    redirect_target,
    retry_seconds,
)


async def test_origin_boundary(hass, aiohttp_server, socket_enabled):
    received = []

    async def destination(req):
        received.append((dict(req.headers), await req.read()))
        return web.Response(text="public", headers={"ETag": "other", "Last-Modified": "another"})

    second = web.Application()
    second.router.add_route("*", "/end", destination)
    target = await aiohttp_server(second)

    async def redirect(req):
        if req.path == "/start":
            raise web.HTTPTemporaryRedirect("/hop")
        raise web.HTTPTemporaryRedirect(str(target.make_url("/end")))

    first = web.Application()
    first.router.add_route("*", "/{path}", redirect)
    source = await aiohttp_server(first)
    client = WebDataClient(hass)
    url = str(source.make_url("/start"))
    for opts in [
        {"headers": {name: "sample"}}
        for name in ("X-API-Key", "Cookie", "Authorization", "X-Custom")
    ] + [{"method": "POST", "payload": "sample"}]:
        with pytest.raises(WebDataConnectionError, match="Unsafe redirect"):
            await client.async_fetch(url, **opts)
        assert not received
    response = await client.async_fetch(url, etag="internal", last_modified="private")
    assert response.text == "public"
    assert response.etag is None and response.last_modified is None
    assert len(received) == 1
    assert "If-None-Match" not in received[0][0]
    assert "If-Modified-Since" not in received[0][0]


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
async def test_same_origin_and_loops(hass, aiohttp_server, socket_enabled, status):
    async def handle(req):
        if req.path == "/end":
            assert req.headers["X-Key"] == "test"
            if status in (307, 308):
                assert req.method == "POST" and await req.text() == "payload"
            else:
                assert (
                    req.method == "GET"
                    and not await req.read()
                    and "Content-Type" not in req.headers
                )
            return web.Response(text="ok")
        if req.path == "/limit":
            return web.Response(status=429, headers={"Retry-After": "900"})
        return web.Response(
            status=status, headers={"Location": "/loop" if req.path == "/loop" else "end"}
        )

    app = web.Application()
    app.router.add_route("*", "/{path}", handle)
    server = await aiohttp_server(app)
    client = WebDataClient(hass)
    assert (
        await client.async_fetch(
            str(server.make_url("/go")), method="POST", payload="payload", headers={"X-Key": "test"}
        )
    ).text == "ok"
    with pytest.raises(WebDataConnectionError, match="Too many redirects"):
        await client.async_fetch(str(server.make_url("/loop")))
    with pytest.raises(WebDataConnectionError) as err:
        await client.async_fetch(str(server.make_url("/limit")))
    assert err.value.retry_after == 900


@pytest.mark.parametrize(
    "url",
    [
        "http://example.test/",
        "file:///tmp/x",
        "https://name@example.test/",
        "//example.test:8443/path",
        "https://other.test",
    ],
)
def test_block_invalid_or_insecure_hops(url):
    with pytest.raises(WebDataConnectionError):
        redirect_target(URL("https://example.test"), url, True)


def test_public_downgrade_blocked():
    with pytest.raises(WebDataConnectionError):
        redirect_target(URL("https://example.test/"), "http://other.test/", False)


def test_retry_values():
    now = datetime(2026, 12, 29, tzinfo=UTC)
    assert retry_seconds("Tue, 29 Dec 2026 01:00:00 GMT", now) == 3600
    assert retry_seconds("invalid", now) is None
    assert retry_seconds("60", now) == 60
