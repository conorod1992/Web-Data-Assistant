"""Validate connection addresses and expose only a source origin outside the editor."""

from __future__ import annotations

import re
from urllib.parse import urlsplit, urlunsplit


def display_origin(value: str) -> str:
    """Omit userinfo, paths, queries and fragments. Fail closed for malformed URLs."""
    try:
        parts = urlsplit(value)
        if (
            parts.scheme not in {"http", "https"}
            or not parts.hostname
            or re.search(r"[\s{}\\]", parts.netloc)
            or re.search(r"[\x00-\x1f\x7f]", value)
        ):
            return ""
        host = parts.hostname
        if ":" in host:
            host = f"[{host}]"
        if parts.port is not None:
            host = f"{host}:{parts.port}"
        return urlunsplit((parts.scheme, host, "", "", ""))
    except ValueError:
        return ""
