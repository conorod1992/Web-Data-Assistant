"""HTTP client for Web Data Assistant sources."""

from __future__ import annotations

import asyncio
import codecs
import re
from contextlib import asynccontextmanager
from datetime import datetime
from email.utils import parsedate_to_datetime
from math import ceil
from typing import Any

import aiohttp
from bs4.dammit import EncodingDetector
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util import dt as dt_util
from yarl import URL

from .const import DEFAULT_REQUEST_TIMEOUT, MAX_RESPONSE_BYTES, METHOD_GET
from .json_data import load_json
from .models import FetchResponse


class WebDataError(Exception):
    """Base error raised by Web Data Assistant."""


class WebDataConnectionError(WebDataError):
    """Raised when a source cannot be reached successfully."""

    def __init__(
        self, message: str, *, status: int | None = None, retry_after: int | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


class WebDataRedirectError(WebDataConnectionError):
    """A redirect cannot be followed safely."""


class WebDataRedirectAuthError(WebDataConnectionError):
    """The final origin denied a request after private details were withheld."""


class WebDataResponseError(WebDataError):
    """Raised when a source returns an unusable response."""


def dated_url(url: str) -> str:
    """Expand a closed set of date fields using Home Assistant local time."""
    today = dt_util.now().date()
    return (
        url.replace("{today}", today.isoformat())
        .replace("{yyyy}", f"{today.year:04d}")
        .replace("{mm}", f"{today.month:02d}")
        .replace("{dd}", f"{today.day:02d}")
    )


def request_headers_for(
    method: str, headers: dict[str, str] | None, payload: str | None, body_format: str
) -> dict[str, str]:
    """Validate headers and select a content type without changing the payload."""
    result = dict(headers or {})
    lower = set()
    for name, value in result.items():
        key = name.casefold()
        if (
            not re.fullmatch(r"[a-zA-Z0-9!#$%&'*+.^_`|~-]+", name)
            or re.search(r"[\x00-\x08\x0a-\x1f\x7f]", value)
            or key in lower
            or key in {"content-length", "transfer-encoding"}
        ):
            raise WebDataResponseError("Check header names, duplicates and line breaks.")
        lower.add(key)
    if method.upper() == METHOD_GET:
        return result
    if body_format == "custom" and not any(
        name.casefold() == "content-type" and value.strip() for name, value in result.items()
    ):
        raise WebDataResponseError("Set a Content-Type header for a custom request body.")
    if body_format == "json" or (
        body_format == "auto" and payload and payload.lstrip().startswith(("{", "["))
    ):
        try:
            load_json(payload or "")
        except (ValueError, RecursionError) as err:
            if body_format == "json":
                raise WebDataResponseError("The request body must be valid JSON.") from err
        else:
            body_format = "json"
    if "content-type" not in lower and payload is not None:
        result["Content-Type"] = {
            "json": "application/json",
            "form": "application/x-www-form-urlencoded",
        }.get(body_format, "text/plain; charset=utf-8")
    return result


def decode_body(body: bytes, charset: str | None, parse_json: bool) -> str:
    """Respect byte order marks, HTTP metadata and legacy HTML declarations."""
    if body.startswith(codecs.BOM_UTF8):
        charset = "utf-8-sig"
    elif body.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        charset = "utf-32"
    elif body.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        charset = "utf-16"
    elif not charset and not parse_json:
        charset = EncodingDetector.find_declared_encoding(body[:8192], is_html=True)
    try:
        return body.decode(charset or "utf-8", errors="replace")
    except (LookupError, UnicodeError, ValueError):
        return body.decode("utf-8", errors="replace")


def retry_seconds(value: str, now: datetime) -> int | None:
    """Parse both forms of HTTP Retry-After without trusting unbounded input."""
    try:
        if value.isascii() and value.isdigit():
            seconds = int(value)
            # Some APIs send an absolute reset time. Only interpret plausible
            # timestamps (2000 through 2099) in seconds or milliseconds.
            if 946684800000 <= seconds < 4102444800000:
                seconds = seconds / 1000
            if 946684800 <= seconds < 4102444800:
                return max(0, min(ceil(seconds - now.timestamp()), 86400))
            return min(seconds, 86400)
        date = parsedate_to_datetime(value)
        return max(0, min(ceil((date - now).total_seconds()), 86400))
    except (ValueError, TypeError, OverflowError):
        return None


_PUBLIC_HEADERS = {"accept", "accept-language", "user-agent"}


def _trusted_hop(current: URL, target: URL) -> bool:
    return current.origin() == target.origin() or (
        current.scheme == "http"
        and target.scheme == "https"
        and current.raw_host == target.raw_host
        and current.port == 80
        and target.port == 443
    )


def redirect_target(current: URL, location: str, sensitive: bool) -> URL:
    """Resolve without inherited userinfo. Never accept credentials from Location."""
    target = current.with_user(None).join(URL(location))
    if target.scheme not in {"http", "https"} or not target.host:
        raise WebDataRedirectError("Unsafe redirect blocked. Check the final address.")
    trusted = _trusted_hop(current, target)
    if (
        target.user is not None
        or (current.scheme == "https" and target.scheme != "https")
        or (sensitive and not trusted)
    ):
        raise WebDataRedirectError(
            f"Unsafe redirect blocked. Destination origin: {target.origin()}"
        )
    if trusted and current.user is not None:
        return target.with_user(current.user).with_password(current.password)
    return target


class WebDataClient:
    """Small Home Assistant-aware HTTP client shared by setup and coordinators."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialise the client."""
        self._hass = hass
        self._session = async_get_clientsession(hass)

    @asynccontextmanager
    async def _request(self, method: str, url: str, **kwargs: Any):
        """Keep redirects inside the original request timeout and close every hop."""
        current = URL(url)
        changed_origin = False
        withheld = False
        for _ in range(10):
            async with self._session.request(
                method, str(current), allow_redirects=False, **kwargs
            ) as response:
                if response.status not in (301, 302, 303, 307, 308) or not response.headers.get(
                    "Location"
                ):
                    if withheld and response.status in (401, 403):
                        raise WebDataRedirectAuthError(
                            f"Redirected request denied (HTTP {response.status}). "
                            f"Private request details were withheld. Verify the destination and "
                            f"enter the final address directly. Destination origin: {current.origin()}",
                            status=response.status,
                        )
                    yield response, changed_origin
                    return
                target = redirect_target(
                    current,
                    response.headers["Location"],
                    method == "POST" and response.status in (307, 308),
                )
                if target.origin() != current.origin():
                    # Even conditional validators belong to the previous origin.
                    changed_origin = True
                    trusted = _trusted_hop(current, target)
                    if not trusted and (
                        current.user is not None
                        or "data" in kwargs
                        or any(
                            name.lower() not in _PUBLIC_HEADERS
                            and name.lower() not in {"if-none-match", "if-modified-since", "host"}
                            for name in kwargs["headers"] or {}
                        )
                    ):
                        withheld = True
                    kwargs["headers"] = {
                        k: v
                        for k, v in (kwargs["headers"] or {}).items()
                        if (trusted or k.lower() in _PUBLIC_HEADERS)
                        and k.lower() not in ("if-none-match", "if-modified-since", "host")
                    }
                if method == "POST" and response.status in (301, 302, 303):
                    method = "GET"
                    kwargs.pop("data", None)
                    kwargs["headers"] = {
                        k: v
                        for k, v in (kwargs["headers"] or {}).items()
                        if k.lower() != "content-type"
                    }
                current = target
        raise WebDataRedirectError("Too many redirects. Check the final address.")

    async def async_fetch(
        self,
        url: str,
        *,
        method: str = METHOD_GET,
        headers: dict[str, str] | None = None,
        payload: str | None = None,
        body_format: str = "auto",
        verify_ssl: bool = True,
        parse_json: bool = False,
        etag: str | None = None,
        last_modified: str | None = None,
    ) -> FetchResponse:
        """Fetch one web source and optionally decode JSON."""
        url = dated_url(url)
        request_headers = request_headers_for(method, headers, payload, body_format)
        lower_header_names = {name.casefold() for name in request_headers}
        if etag and "if-none-match" not in lower_header_names:
            request_headers["If-None-Match"] = etag
        if last_modified and "if-modified-since" not in lower_header_names:
            request_headers["If-Modified-Since"] = last_modified
        conditional_request = bool(etag or last_modified)

        request_kwargs: dict[str, Any] = {
            "headers": request_headers or None,
            "ssl": None if verify_ssl else False,
        }
        if payload is not None and method.upper() != METHOD_GET:
            request_kwargs["data"] = payload

        try:
            async with asyncio.timeout(DEFAULT_REQUEST_TIMEOUT):
                async with self._request(
                    method.upper(),
                    url,
                    **request_kwargs,
                ) as (response, changed_origin):
                    if response.status == 304 and conditional_request and not changed_origin:
                        return FetchResponse(
                            status=304,
                            content_type=response.headers.get("Content-Type", ""),
                            text="",
                            json_data=None,
                            etag=response.headers.get("ETag") or etag,
                            last_modified=(response.headers.get("Last-Modified") or last_modified),
                            not_modified=True,
                        )

                    if response.status < 200 or response.status >= 300:
                        hint = {
                            401: ". Check the API key or sign-in details.",
                            403: ". Check permissions. The site may block Home Assistant.",
                            404: ". Check the address. The page may have moved.",
                        }.get(response.status, "")
                        raise WebDataConnectionError(
                            f"Source returned HTTP {response.status}{hint}",
                            status=response.status,
                            retry_after=retry_seconds(
                                response.headers.get("Retry-After", ""), dt_util.utcnow()
                            )
                            if response.status == 429
                            else None,
                        )

                    if (
                        response.content_length is not None
                        and response.content_length > MAX_RESPONSE_BYTES
                    ):
                        raise WebDataResponseError(
                            "The source response is too large to process safely"
                        )

                    chunks: list[bytes] = []
                    received = 0
                    async for chunk in response.content.iter_chunked(64 * 1024):
                        received += len(chunk)
                        if received > MAX_RESPONSE_BYTES:
                            raise WebDataResponseError(
                                "The source response is too large to process safely"
                            )
                        chunks.append(chunk)
                    body = b"".join(chunks)

                    text = decode_body(body, response.charset, parse_json)
                    content_type = response.headers.get("Content-Type", "")
                    status = response.status
                    response_etag = None if changed_origin else response.headers.get("ETag")
                    response_last_modified = (
                        None if changed_origin else response.headers.get("Last-Modified")
                    )
        except TimeoutError as err:
            raise WebDataConnectionError("The request timed out") from err
        except (aiohttp.ClientError, ValueError, UnicodeError) as err:
            # Do not surface aiohttp's raw exception string: connector errors can
            # contain the requested URL, including sensitive query parameters.
            error_type = type(err).__name__
            raise WebDataConnectionError(f"The source could not be reached ({error_type})") from err

        json_data: Any | None = None
        if parse_json:
            try:
                json_data = await self._hass.async_add_executor_job(load_json, text)
            except (TypeError, ValueError, RecursionError) as err:
                raise WebDataResponseError(
                    "The source responded successfully but did not return valid JSON"
                ) from err

        return FetchResponse(
            status=status,
            content_type=content_type,
            text=text,
            json_data=json_data,
            etag=response_etag,
            last_modified=response_last_modified,
        )
