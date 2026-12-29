"""Start real HA with Scrape, then cold-start twice without the upstream API."""

from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

DOMAIN = "web_data_assistant"


class Weather(BaseHTTPRequestHandler):
    offline = False

    def do_GET(self):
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


async def boot(config_dir: str, url: str, cycle: str):
    """No pytest plugin, mocks, external services or preexisting HA config."""
    sys.path.insert(0, config_dir)
    from homeassistant import bootstrap, loader
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er
    from homeassistant.setup import async_setup_component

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
        "http": {"server_host": ["127.0.0.1"], "server_port": 18123},
        "frontend": {},
    }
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
        assert state("door", "binary_sensor").state == "on"
        assert state("day").state == "2026-12-29"
        assert state("time").state.startswith("2026-12-29T11:00:00")
        print(f"Boot {cycle}: {reading}", flush=True)
    finally:
        await hass.async_stop()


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
        for cycle in range(3):
            Weather.offline = cycle > 0
            subprocess.run(
                [sys.executable, __file__, folder, url, str(cycle)], check=True, timeout=100
            )
        server.shutdown()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        asyncio.run(boot(*sys.argv[1:]))
    else:
        main()
