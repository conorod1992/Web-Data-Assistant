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

from ha_logs import CheckLogs
from ha_upgrade import upgrades, verify_upgrade

DOMAIN = "web_data_assistant"
COMPONENTS = Path(
    os.environ.get("WDA_COMPONENTS", Path(__file__).resolve().parents[1] / "custom_components")
)


class Weather(BaseHTTPRequestHandler):
    offline = False
    places_requested = False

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
                    '<meta charset="windows-1252"><p id="cost"><span>£12</span> \n <span>.99</span></p><div>In stock</div><div>In stock</div>'
                    '<p id="degrees"><span>14</span> \n <span>.6 °C</span></p>'
                    '<aside hidden><b class="offer">3</b><b class="offer">7</b></aside><b class="offer">5</b>'
                    '<script type="application/ld+json">{"town":"Dublin"}</script>'
                ).encode("cp1252")
            )
            return
        self.send_response(503 if self.offline else 200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if self.path == "/places" and not self.offline:
            places = [
                {"name": "Dublin", "temperature": "21 °C"},
                {"name": "Cork", "temperature": "12 °C"},
            ]
            # Only the preview puts Dublin first. A positional selection would
            # silently read Cork during the verification and live sensor checks.
            if Weather.places_requested:
                places.reverse()
            Weather.places_requested = True
            self.wfile.write(json.dumps({"places": places}).encode())
            return
        if not self.offline:
            # Keep the five-item native setup fixture small enough for HA's
            # checkboxes. Use a larger response for the existing source.
            station = {
                "gust": None,
                "energy_price": "€0.25/kWh",
                "shop": "Open now",
                "epoch": 1700000000123,
                "local_time": "2026-12-29 06:00:00",
            }
            self.wfile.write(
                json.dumps(
                    {
                        "temp": "21 °C",
                        "open": "yes",
                        **(station if self.path == "/station" else {}),
                        "data": {"station": "Dublin"},
                        "date": "2026-12-29",
                        "observed": "2026-12-29T11:00:00Z",
                        **({"wind": 8} if self.path == "/legacy" else {}),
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

    cache_test = bool(os.environ.get("WDA_BROWSER_CACHE")) and Path(config_dir).name == "0.7.0"
    if cycle == "0" or (cache_test and cycle == "previous"):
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
    if os.environ.get("WDA_BROWSER") or cache_test:
        config["recorder"] = {}
    assert await bootstrap.async_from_config_dict(config, hass)
    await hass.async_start()
    try:
        assert await async_setup_component(hass, "scrape", {})
        if cycle == "0":
            await check_setup(hass, url, port)
        assert await async_setup_component(hass, DOMAIN, {})
        if cycle in ("previous", "upgraded"):
            await verify_upgrade(hass, url, cycle == "previous")
            if cache_test:
                await check_panel(
                    hass,
                    url,
                    port,
                    "ha_cached_upgrade.mjs",
                    {
                        "profile": hass.config.path("browser-profile"),
                        "phase": cycle,
                    },
                )
            return
        if cycle == "0":
            result = await hass.config_entries.flow.async_init(
                DOMAIN,
                context={"source": "user"},
                data={
                    "_panel_create": True,
                    "source_name": "Station",
                    "source_type": "json",
                    "url": url.rsplit("/", 1)[0] + "/station",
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
                        {
                            "key": "gust",
                            "name": "Gust",
                            "path": "/gust",
                            "value_type": "number",
                            "unit": "m/s",
                        },
                        {
                            "key": "shop",
                            "name": "Shop",
                            "path": "/shop",
                            "value_type": "binary",
                            "on_words": ["Open now"],
                            "off_words": ["Back later"],
                        },
                        {
                            "key": "epoch",
                            "name": "Updated",
                            "path": "/epoch",
                            "value_type": "timestamp",
                            "time_format": "unix_ms",
                        },
                        {
                            "key": "local_time",
                            "name": "Local time",
                            "path": "/local_time",
                            "value_type": "timestamp",
                        },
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
        assert state("shop", "binary_sensor").state == "on"
        assert state("gust").state == ("unknown" if cycle == "0" else "unavailable")
        assert state("epoch").state.startswith("2023-11-14T22:13:20")
        # HA is set to America/New_York. The response has no UTC offset.
        assert state("local_time").state.startswith("2026-12-29T11:00:00")
        assert state("day").state == "2026-12-29"
        assert state("time").state.startswith("2026-12-29T11:00:00")
        print(f"Boot {cycle}: {reading}", flush=True)
        if cycle == "0":
            hass.config_entries.async_update_entry(entry, title="Local weather")
        assert entry.title == "Local weather"
        if cycle == "0" and os.environ.get("WDA_BROWSER"):
            await check_panel(hass, url, port)
            assert entry.title == "Local weather"
            price = next(
                row for row in entry.data["entities"] if row.get("path") == "/energy_price"
            )
            assert price["unit"] == "EUR/kWh" and price["number_format"] == "decimal_dot"
            assert price["state_class"] == "measurement" and "device_class" not in price
            assert state(price["key"]).state == "0.25" and state("gust").state == "unknown"
    finally:
        await hass.async_stop()


async def check_setup(hass, url, port):
    """Start with no entries and exercise HA's actual Add Integration HTTP views."""
    from aiohttp import ClientSession
    from homeassistant.auth.const import GROUP_ID_ADMIN
    from homeassistant.helpers import entity_registry as er
    from homeassistant.setup import async_setup_component

    assert not hass.config_entries.async_entries(DOMAIN)
    assert await async_setup_component(hass, "config", {})
    if os.environ.get("WDA_BROWSER"):
        await check_panel(hass, url, port, "ha_setup.mjs")
        await hass.async_block_till_done()
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assert entry.title == "Native station" and entry.state.value == "loaded"
        assert not entry.data.get("headers"), "Cleared headers came back after a retry"
        assert "/open" in {row["path"] for row in entry.data["entities"]}
        assert entry.options["scan_interval"] == 17
        await hass.config_entries.async_remove(entry.entry_id)
        await hass.async_block_till_done()
    origin = f"http://127.0.0.1:{port}"
    user = await hass.auth.async_create_user("Setup test", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, client_id=origin + "/")
    access = hass.auth.async_create_access_token(token, "127.0.0.1")
    endpoint = origin + "/api/config/config_entries"
    async with ClientSession(headers={"Authorization": f"Bearer {access}"}) as client:

        async def submit(path, data, expected):
            async with client.post(endpoint + path, json=data) as response:
                assert response.status == 200, (expected, response.status)
                result = await response.json()
            assert (result.get("step_id") or result["type"]) == expected, (
                expected,
                result["type"],
                result.get("errors"),
            )
            if result["type"] == "form":
                assert result["data_schema"] and isinstance(result["data_schema"], list)
            return result

        for mode in ("json_values", "json_full", "scrape"):
            page = mode == "scrape"
            flow = await submit("/flow", {"handler": DOMAIN}, "user")
            path = "/flow/" + flow["flow_id"]
            await submit(
                path,
                {"source_name": "  Test source  ", "source_type": "scrape" if page else "json"},
                "source",
            )
            target = url.rsplit("/", 1)[0] + "/page" if page else url
            if mode == "json_values":
                retry = await submit(path, {"url": url + "/expired"}, "source")
                assert retry["errors"] == {"base": "unauthorized"}
            if mode == "json_full":
                options = await submit(
                    path, {"url": target, "connection_options": True}, "connection"
                )
                assert {field["name"] for field in options["data_schema"]} == {
                    "url",
                    "method",
                    "headers",
                    "payload",
                    "verify_ssl",
                }
            await submit(path, {"url": target}, "scrape_search" if page else "json_mode")
            if page:
                await submit(path, {"search_text": "  £12.99  "}, "scrape_value")
                await submit(
                    path,
                    {"sensor_name": "  Price  ", "unit": "GBP", "add_another": True},
                    "scrape_search",
                )
                await submit(path, {"search_text": "In stock"}, "scrape_match")
                await submit(path, {"match": "0"}, "scrape_value")
                await submit(path, {"sensor_name": "Stock"}, "behaviour")
            else:
                await submit(path, {"next_step_id": mode}, mode)
                data = {"confirm": True} if mode == "json_full" else {"selected_values": ["/open"]}
                await submit(path, data, "behaviour")
            await submit(
                path,
                {"scan_interval": 5, "failure_mode": "keep_last", "max_stale_minutes": 30},
                "create_entry",
            )
            await hass.async_block_till_done()
            (entry,) = hass.config_entries.async_entries(DOMAIN)
            assert entry.state.value == "loaded" and entry.title == "Test source"
            rows = entry.data["entities"]
            registry = er.async_get(hass)
            readings = [
                hass.states.get(
                    registry.async_get_entity_id("sensor", DOMAIN, f"{entry.entry_id}_{row['key']}")
                )
                for row in rows
            ]
            if page:
                assert [row["name"] for row in rows] == ["Price", "Stock"]
                assert [state.state for state in readings] == ["12.99", "In stock"]
            elif mode == "json_full":
                assert readings[0].state == "Loaded"
                assert readings[0].attributes["data"]["temp"] == "21 °C"
            else:
                assert [state.state for state in readings] == ["yes"]
            options = await submit("/options/flow", {"handler": entry.entry_id}, "init")
            await submit(
                "/options/flow/" + options["flow_id"],
                {"scan_interval": 10, "failure_mode": "keep_last"},
                "create_entry",
            )
            await hass.async_block_till_done()
            assert entry.state.value == "loaded"
            assert entry.options["scan_interval"] == 10
            assert entry.data["max_stale_minutes"] == 30
            assert entry.options["max_stale_minutes"] is None
            await hass.config_entries.async_remove(entry.entry_id)
            await hass.async_block_till_done()
            assert not hass.config_entries.async_entries(DOMAIN)
            assert all(hass.states.get(state.entity_id) is None for state in readings)
            print(f"HA setup and options over HTTP passed for {mode}", flush=True)


async def check_panel(hass, url, port, script="ha_panel.mjs", extra=None):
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
        str(Path(__file__).with_name(script)),
        stdin=asyncio.subprocess.PIPE,
    )
    await proc.communicate(json.dumps({"auth": auth, "url": url, **(extra or {})}).encode())
    assert proc.returncode == 0, "The live HA panel check failed"


def check_metadata():
    """Use the installed HA's unit and statistics rules for all suggestions."""
    from homeassistant.components.sensor.const import (
        DEVICE_CLASS_STATE_CLASSES,
        DEVICE_CLASS_UNITS,
    )

    choices = {
        device: {"units": list(units), "states": list(DEVICE_CLASS_STATE_CLASSES[device])}
        for device, units in DEVICE_CLASS_UNITS.items()
        if units and device in DEVICE_CLASS_STATE_CLASSES
    }
    subprocess.run(
        ["node", str(Path(__file__).with_name("ha_metadata.mjs"))],
        input=json.dumps(choices).encode(),
        check=True,
    )


def main():
    if os.environ.get("WDA_BROWSER"):
        check_metadata()
    with (
        tempfile.TemporaryDirectory() as folder,
        ThreadingHTTPServer(("127.0.0.1", 0), Weather) as server,
    ):
        shutil.copytree(
            COMPONENTS,
            Path(folder) / "custom_components",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/weather"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = str(sock.getsockname()[1])

        def run(directory, cycle):
            subprocess.run(
                [sys.executable, __file__, directory, url, port, cycle], check=True, timeout=120
            )

        if os.environ.get("WDA_UPGRADE"):
            upgrades(folder, COMPONENTS, run)
        else:
            for cycle in range(3):
                Weather.offline = cycle > 0
                run(folder, str(cycle))
        server.shutdown()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        with CheckLogs(
            offline=sys.argv[-1] in ("1", "2"),
            expired_key=sys.argv[-1] == "0" and bool(os.environ.get("WDA_BROWSER")),
        ):
            asyncio.run(boot(*sys.argv[1:]))
    else:
        main()
