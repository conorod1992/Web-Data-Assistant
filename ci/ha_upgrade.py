"""Create actual entries with published integration versions, then upgrade in place."""

import io
import json
import os
import shutil
import subprocess
import time
import zipfile
from pathlib import Path

DOMAIN = "web_data_assistant"
RELEASES = {
    "0.2.0": "42d2d1697ad3018e013cb1487720c2f215f0c75d",
    "0.6.1": "627d82d093cf1a65320c892c4b6cefc9b5f3a005",
    "0.6.0": "bb352df2c4f9b5a51a27623e64ee82d6c7d9583a",
    "0.7.0": "aec69b4e116b8170635cfc93493bece1c4d17511",
}


def upgrades(root, components, run):
    """Use distinct HA processes, preserving storage and the entity registry on disk."""
    for version, revision in RELEASES.items():
        folder = Path(root) / version
        previous = subprocess.check_output(
            ["git", "archive", "--format=zip", revision, "custom_components"]
        )
        with zipfile.ZipFile(io.BytesIO(previous)) as bundle:
            bundle.extractall(folder)
        installed = folder / "custom_components"
        assert json.loads((installed / DOMAIN / "manifest.json").read_text())["version"] == version
        if version == "0.7.0":
            # Reproduce heuristic freshness on a long-installed, unversioned bundle.
            then = time.time() - 60 * 86400
            for path in (installed / DOMAIN / "frontend").glob("*.js"):
                os.utime(path, (then, then))
        run(folder, "previous")
        # Replace the integration directory as HACS does, with no files left over.
        installed.rename(folder / "previous")
        shutil.copytree(components, installed, ignore=shutil.ignore_patterns("__pycache__"))
        run(folder, "upgraded")
        print(f"Upgrade from {version} passed", flush=True)


async def verify_upgrade(hass, url, initial):
    """Exercise JSON and HTML entries, options, user customizations and unique IDs."""
    from homeassistant.helpers import entity_registry as er

    if initial:
        for kind, path, entity in [
            (
                "json",
                "/legacy",
                {
                    "key": "wind",
                    "name": "Wind",
                    "path": "/wind",
                    "value_type": "number",
                    "attributes": {"city": "/data/station"},
                },
            ),
            (
                "scrape",
                "/page",
                {
                    "key": "stock",
                    "name": "Stock",
                    "selector": "div",
                    "index": 0,
                    "value_type": "text",
                },
            ),
        ]:
            result = await hass.config_entries.flow.async_init(
                DOMAIN,
                context={"source": "user"},
                data={
                    "_panel_create": True,
                    "source_name": f"Stored {kind}",
                    "source_type": kind,
                    "url": url.rsplit("/", 1)[0] + path,
                    "entities": [entity]
                    + (
                        [
                            {
                                "key": "price",
                                "name": "Price",
                                "selector": "#cost",
                                "index": 0,
                                "value_type": "number",
                                "unit": "GBP",
                                "number_format": "decimal_dot",
                            },
                            {
                                "key": "degrees",
                                "name": "Split temperature",
                                "selector": "#degrees",
                                "value_type": "number",
                                "unit": "°C",
                                "number_format": "decimal_dot",
                            },
                            {
                                "key": "hidden_count",
                                "name": "Offers",
                                "selector": "aside b",
                                "operation": "count",
                                "value_type": "number",
                            },
                            {
                                "key": "mixed_sum",
                                "name": "Total",
                                "selector": "b.offer",
                                "operation": "sum",
                                "value_type": "number",
                            },
                        ]
                        if kind == "scrape" and Path(hass.config.config_dir).name == "0.7.0"
                        else []
                    ),
                    "scan_interval": 5,
                    "failure_mode": "unavailable",
                },
            )
            assert result["type"] == "create_entry", result["type"]
            await hass.async_block_till_done()
            entry = result["result"]
            hass.config_entries.async_update_entry(
                entry, options={"scan_interval": 19, "failure_mode": "keep_last"}
            )
    await hass.async_block_till_done()
    entries = hass.config_entries.async_entries(DOMAIN)
    assert len(entries) == 2
    registry = er.async_get(hass)
    saved = {}
    for entry in entries:
        assert entry.state.value == "loaded", entry.state
        kind = entry.data["source_type"]
        key = "wind" if kind == "json" else "stock"
        unique_id = f"{entry.entry_id}_{key}"
        entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
        assert entity_id
        if initial:
            registry.async_update_entity(
                entity_id, name=f"My {key}", new_entity_id=f"sensor.my_{key}"
            )
            await hass.async_block_till_done()
            entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
        assert entity_id == f"sensor.my_{key}"
        record = registry.async_get(entity_id)
        assert record.name == f"My {key}" and record.device_id
        state = hass.states.get(entity_id)
        assert state.state == ("8" if kind == "json" else "In stock"), state
        if kind == "json":
            assert state.attributes["city"] == "Dublin"
        extras = set()
        if kind == "scrape" and Path(hass.config.config_dir).name == "0.7.0":
            price_key = f"{entry.entry_id}_price"
            price = registry.async_get_entity_id("sensor", DOMAIN, price_key)
            assert hass.states.get(price).state == "12.99"
            extras.add(price_key)
            for name, value in (("hidden_count", "2"), ("mixed_sum", "15"), ("degrees", "14.6")):
                uid = f"{entry.entry_id}_{name}"
                eid = registry.async_get_entity_id("sensor", DOMAIN, uid)
                assert hass.states.get(eid).state == value
                extras.add(uid)
        if not initial:
            assert entry.runtime_data.update_interval.total_seconds() == 19 * 60
            assert {
                row.unique_id for row in er.async_entries_for_config_entry(registry, entry.entry_id)
            } == {unique_id, f"{entry.entry_id}:source_status", *extras}
        saved[entry.entry_id] = [
            entry.title,
            dict(entry.data),
            dict(entry.options),
            unique_id,
            record.id,
            record.device_id,
        ]
    snapshot = Path(hass.config.path("before.json"))
    if initial:
        snapshot.write_text(json.dumps(saved))
    else:
        expected = json.loads(snapshot.read_text())
        for record in expected.values():
            for row in record[1]["entities"]:
                if row["key"] in ("hidden_count", "mixed_sum"):
                    row["include_hidden"] = True
        assert expected == saved
