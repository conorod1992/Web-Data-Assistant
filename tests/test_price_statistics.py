"""An instantaneous price must reach the recorder's hourly statistics table."""

from datetime import timedelta
from unittest.mock import patch

import pytest
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
    do_adhoc_statistics,
)

from custom_components.web_data_assistant.const import DOMAIN
from custom_components.web_data_assistant.models import FetchResponse


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(recorder_db_url, enable_custom_integrations):
    """The recorder test database must be allocated before HA starts."""


@pytest.mark.parametrize("enable_statistics", [True])
async def test_unit_price_generates_hourly_price_history(
    hass, freezer, recorder_mock, enable_statistics
):
    """Compile the last five minutes of the hour and query HA's public statistics API."""
    start = dt_util.utcnow().replace(minute=55, second=0, microsecond=0) + timedelta(hours=1)
    freezer.move_to(start)
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Tariffs",
        data={
            "source_name": "Tariffs",
            "source_type": "json",
            "url": "https://example.test/tariffs",
            "entities": [
                {
                    "name": "Energy price",
                    "key": "price",
                    "path": "/cost",
                    "value_type": "number",
                    "state_class": "measurement",
                    "unit": "EUR/kWh",
                }
            ],
        },
    )
    entry.add_to_hass(hass)
    with patch(
        "custom_components.web_data_assistant.client.WebDataClient.async_fetch",
        return_value=FetchResponse(200, "application/json", "", {"cost": "€0.25/kWh"}),
    ) as fetch:
        assert await hass.config_entries.async_setup(entry.entry_id)
        await async_wait_recording_done(hass)
        eid = er.async_get(hass).async_get_entity_id("sensor", DOMAIN, f"{entry.entry_id}_price")
        assert hass.states.get(eid).state == "0.25"
        freezer.move_to(start + timedelta(minutes=2))
        fetch.return_value = FetchResponse(200, "application/json", "", {"cost": "€0.35/kWh"})
        await entry.runtime_data.async_refresh()
        await async_wait_recording_done(hass)
        end = start + timedelta(minutes=5)
        freezer.move_to(end)
        do_adhoc_statistics(hass, start=start)
        await async_wait_recording_done(hass)
        rows = await recorder_mock.async_add_executor_job(
            statistics_during_period,
            hass,
            end - timedelta(hours=1),
            end,
            {eid},
            "hour",
            None,
            {"min", "mean", "max"},
        )
        (price,) = rows[eid]
        assert price["min"] == pytest.approx(0.25)
        assert price["max"] == pytest.approx(0.35)
        assert price["mean"] == pytest.approx(0.31)
