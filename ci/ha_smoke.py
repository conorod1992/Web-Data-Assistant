"""Start real HA with Scrape, then cold-start twice without the upstream API."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

DOMAIN = "web_data_assistant"


class Weather(BaseHTTPRequestHandler):
    offline = False

    def do_GET(self):
        if self.path.endswith("/expired"):
            self.send_error(401)
            return
        if self.path == "/page":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(
                (
                    '<meta charset="windows-1252"><p id="cost">£12<span>.99</span></p>'
                    '<script type="application/ld+json">{"town":"Dublin"}</script>'
                ).encode("cp1252")
            )
            return
        self.send_response(503 if self.offline else 200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if not self.offline:
            self.wfile.write(
                json.dumps(
                    {
                        "temp": "21 °C",
                        "open": "yes",
                        "data": {"station": "Dublin"},
                        "date": "2026-12-29",
                        "observed": "2026-12-29T11:00:00Z",
                    }
                ).encode()
            )


async def boot(config_dir: str, url: str, port: str, cycle: str):
    """No pytest plugin, mocks, external services or preexisting HA config."""
    sys.path.insert(0, config_dir)
    from homeassistant import bootstrap, loader
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er
    from homeassistant.setup import async_setup_component

    if cycle == "0":
        from homeassistant.components.onboarding import STEPS, STORAGE_VERSION

        storage = Path(config_dir, ".storage")
        storage.mkdir(exist_ok=True)
        (storage / "onboarding").write_text(
            json.dumps(
                {
                    "version": STORAGE_VERSION,
                    "key": "onboarding",
                    "data": {"done": list(STEPS)},
                }
            )
        )

    hass = HomeAssistant(config_dir)
    loader.async_setup(hass)
    hass.config.skip_pip = True
    config = {
        "homeassistant": {
            "unit_system": "us_customary",
            "time_zone": "America/New_York",
            "latitude": 40,
            "longitude": -74,
            "elevation": 10,
            "country": "US",
        },
        "http": {"server_host": ["127.0.0.1"], "server_port": int(port)},
        "frontend": {},
    }
    if os.environ.get("WDA_BROWSER"):
        config["recorder"] = {}
    assert await bootstrap.async_from_config_dict(config, hass)
    await hass.async_start()
    try:
        assert await async_setup_component(hass, "scrape", {})
        assert await async_setup_component(hass, DOMAIN, {})
        if cycle == "0":
            result = await hass.config_entries.flow.async_init(
                DOMAIN,
                context={"source": "user"},
                data={
                    "_panel_create": True,
                    "source_name": "Station",
                    "source_type": "json",
                    "url": url,
                    "failure_mode": "keep_last",
                    "entities": [
                        {
                            "key": "temp",
                            "name": "Temperature",
                            "path": "/temp",
                            "value_type": "number",
                            "unit": "°C",
                            "device_class": "temperature",
                            "state_class": "measurement",
                            "attributes": {"data": "/data"},
                        },
                        {"key": "door", "name": "Door", "path": "/open", "value_type": "binary"},
                        {"key": "day", "name": "Day", "path": "/date", "value_type": "date"},
                        {
                            "key": "time",
                            "name": "Time",
                            "path": "/observed",
                            "value_type": "timestamp",
                        },
                    ],
                },
            )
            assert result["type"] == "create_entry", result
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert entry.state.value == "loaded", entry.state
        registry = er.async_get(hass)

        def state(key, platform="sensor"):
            entity_id = registry.async_get_entity_id(platform, DOMAIN, f"{entry.entry_id}_{key}")
            assert entity_id
            return hass.states.get(entity_id)

        reading = state("temp")
        assert reading.state == "69.8", reading
        assert reading.attributes["unit_of_measurement"] == "°F"
        assert reading.attributes["data"] == {"station": "Dublin"}
        assert reading.attributes["source_available"] is (cycle == "0")
        status_id = registry.async_get_entity_id(
            "sensor", DOMAIN, f"{entry.entry_id}:source_status"
        )
        health = hass.states.get(status_id)
        assert health.state == ("ok" if cycle == "0" else "source_error")
        if cycle != "0":
            assert "503" in health.attributes["source_error"]
        assert state("door", "binary_sensor").state == "on"
        assert state("day").state == "2026-12-29"
        assert state("time").state.startswith("2026-12-29T11:00:00")
        print(f"Boot {cycle}: {reading}", flush=True)
        if cycle == "0" and os.environ.get("WDA_BROWSER"):
            await check_panel(hass, url, port)
    finally:
        await hass.async_stop()


async def check_panel(hass, url, port):
    """Use only the disposable loopback instance, with credentials passed via stdin."""
    from homeassistant.auth.const import GROUP_ID_ADMIN

    origin = f"http://127.0.0.1:{port}"
    user = await hass.auth.async_create_user("Local test", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, client_id=origin + "/")
    auth = {
        "access_token": hass.auth.async_create_access_token(token, "127.0.0.1"),
        "token_type": "Bearer",
        "expires_in": 1800,
        "expires": (time.time() + 1800) * 1000,
        "hassUrl": origin,
        "clientId": origin + "/",
    }
    proc = await asyncio.create_subprocess_exec(
        "node",
        str(Path(__file__).with_name("ha_panel.mjs")),
        stdin=asyncio.subprocess.PIPE,
    )
    await proc.communicate(json.dumps({"auth": auth, "url": url}).encode())
    assert proc.returncode == 0, "The live HA panel check failed"


def main():
    with (
        tempfile.TemporaryDirectory() as folder,
        ThreadingHTTPServer(("127.0.0.1", 0), Weather) as server,
    ):
        shutil.copytree(
            Path(__file__).resolve().parents[1] / "custom_components",
            Path(folder) / "custom_components",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/weather"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = str(sock.getsockname()[1])
        for cycle in range(3):
            Weather.offline = cycle > 0
            subprocess.run(
                [sys.executable, __file__, folder, url, port, str(cycle)], check=True, timeout=100
            )
        server.shutdown()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        asyncio.run(boot(*sys.argv[1:]))
    else:
        main()
