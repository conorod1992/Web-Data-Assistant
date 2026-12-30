"""Check actual HTTP boundaries on isolated loopback origins."""

from datetime import UTC, datetime

import pytest
from aiohttp import web
from yarl import URL

from custom_components.web_data_assistant.client import (
    WebDataClient,
    WebDataConnectionError,
    WebDataRedirectAuthError,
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
    with pytest.raises(WebDataConnectionError, match="Unsafe redirect") as err:
        await client.async_fetch(url, method="POST", payload="sample")
    assert str(target.make_url("/end").origin()) in str(err.value)
    assert "/end" not in str(err.value)
    assert not received
    headers = dict.fromkeys(["X-API-Key", "Cookie", "Authorization", "X-Custom"], "secret")
    headers.update({"Accept": "text/plain", "User-Agent": "example", "Accept-Language": "en"})
    response = await client.async_fetch(
        url, headers=headers, etag="internal", last_modified="private"
    )
    assert response.text == "public"
    assert response.etag is None and response.last_modified is None
    assert len(received) == 1
    assert "secret" not in received[0][0].values()
    for key in ("Accept", "User-Agent", "Accept-Language"):
        assert received[0][0][key] == headers[key]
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
    fractional = now.replace(microsecond=500000)
    for offset, expected in ((-299, 0), (-2, 0), (0, 0), (1, 1), (60, 60), (86401, 86400)):
        assert retry_seconds(str(int(now.timestamp()) + offset), fractional) == expected
    assert retry_seconds("0", fractional) == 0
    for scale in (1, 1000):
        for offset, expected in [(-86400, 0), (-301, 0), (0, 0), (60, 60), (86401, 86400)]:
            timestamp = (int(now.timestamp()) + offset) * scale
            assert retry_seconds(str(timestamp), fractional) == expected
    assert retry_seconds(str(int(fractional.timestamp() * 1000) + 1), fractional) == 1
    assert retry_seconds("120000", now) == 86400
    assert retry_seconds("Mon, 28 Dec 2026 23:59:59 GMT", now) == 0

    assert retry_seconds(str(int(now.timestamp()) + 500), now) == 500
    assert retry_seconds("9999999999", now) == 86400
    assert retry_seconds("Thu, 31 Dec 2026 01:00:00 GMT", now) == 86400


def test_standard_upgrade_only():
    current = URL("http://user:pass@site.test")
    assert redirect_target(current, "https://site.test/x", True).user == "user"
    for target in ("https://site.test:8443/x", "https://www.site.test/x", "//new:user@site.test"):
        with pytest.raises(WebDataConnectionError):
            redirect_target(current, target, True)
    assert redirect_target(current, "//elsewhere.test", False).user is None


async def test_relative_and_absolute_auth(hass, aiohttp_server, socket_enabled):
    async def route(req):
        assert req.headers["Authorization"].startswith("Basic ")
        if req.path == "/start":
            raise web.HTTPFound("/relative")
        if req.path == "/relative":
            raise web.HTTPFound(str(server.make_url("/absolute")))
        return web.Response(text="ok")

    app = web.Application()
    app.router.add_get("/{path}", route)
    server = await aiohttp_server(app)
    url = server.make_url("/start").with_user("a").with_password("b")
    assert (await WebDataClient(hass).async_fetch(str(url))).text == "ok"


@pytest.mark.parametrize(
    "location", ["https://user:pass@remote.test/path?secret", "http://remote.test/path?secret"]
)
def test_error_only_exposes_destination_origin(location):
    with pytest.raises(WebDataConnectionError) as err:
        redirect_target(URL("https://source.test"), location, False)
    assert "remote.test" in str(err.value)
    for private in ["user", "pass", "path", "secret"]:
        assert private not in str(err.value)


async def test_post_redirect_becomes_public_get(hass, aiohttp_server, socket_enabled):
    async def end(req):
        assert req.method == "GET" and not await req.read()
        assert "Authorization" not in req.headers and "Content-Type" not in req.headers
        return web.Response(text="done")

    other = web.Application()
    other.router.add_get("/end", end)
    remote = await aiohttp_server(other)

    async def start(req):
        raise web.HTTPSeeOther(str(remote.make_url("/end")))

    app = web.Application()
    app.router.add_post("/start", start)
    source = await aiohttp_server(app)
    result = await WebDataClient(hass).async_fetch(
        str(source.make_url("/start")),
        method="POST",
        payload="secret",
        headers={"Authorization": "secret"},
    )
    assert result.text == "done"


@pytest.mark.parametrize("status", [401, 403])
async def test_redirect_denial_advice_depends_on_actual_removal(
    hass, aiohttp_server, socket_enabled, status
):
    async def end(req):
        assert "X-Api-Key" not in req.headers and "Authorization" not in req.headers
        return web.Response(status=status)

    async def hop(req):
        raise web.HTTPFound("/secret?key=private")

    other = web.Application()
    other.router.add_get("/hop", hop)
    other.router.add_get("/secret", end)
    remote = await aiohttp_server(other)

    async def start(req):
        raise web.HTTPFound(str(remote.make_url("/hop")))

    app = web.Application()
    app.router.add_get("/start", start)
    source = await aiohttp_server(app)
    url = source.make_url("/start")
    client = WebDataClient(hass)
    for origin, headers in [
        (url, {"X-Api-Key": "key"}),
        (url.with_user("user").with_password("token"), {}),
    ]:
        with pytest.raises(WebDataRedirectAuthError) as err:
            await client.async_fetch(str(origin), headers=headers)
        assert err.value.status == status and str(remote.make_url("/").origin()) in str(err.value)
        assert all(x not in str(err.value) for x in ("secret", "private", "token"))
    with pytest.raises(WebDataConnectionError) as err:
        await client.async_fetch(str(url), headers={"Accept": "application/json"}, etag="cached")
    assert type(err.value) is WebDataConnectionError
