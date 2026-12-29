"""Regression tests for the CI checks that protect fresh installs."""

import logging

import pytest
from homeassistant.setup import async_setup_component

from ci.ha_logs import CheckLogs
from custom_components.web_data_assistant.const import DATA_FRONTEND_REGISTERED, DOMAIN
from custom_components.web_data_assistant.frontend import (
    PANEL_URL_PATH,
    async_register_frontend,
)


@pytest.mark.parametrize(
    ("name", "level", "message"),
    [
        ("aiohttp.server", logging.ERROR, "Error handling request"),
        ("asyncio", logging.ERROR, "Task exception was never retrieved"),
        ("homeassistant.components.sensor", logging.WARNING, "invalid state"),
        ("homeassistant.loader", logging.ERROR, "custom integration failed"),
        (
            "custom_components.web_data_assistant.coordinator",
            logging.ERROR,
            "Source returned HTTP 401",
        ),
        ("custom_components.web_data_assistant.entity", logging.WARNING, "failed to restore"),
    ],
)
def test_log_guard_rejects_unexpected_events(name, level, message):
    with pytest.raises(AssertionError, match=message), CheckLogs(expired_key=True):
        logging.getLogger(name).log(level, message)


def test_log_guard_expected_failure_is_scoped_to_its_boot():
    coordinator = logging.getLogger("custom_components.web_data_assistant.coordinator")
    message = "Error fetching Station source data: Source returned HTTP 503"
    with CheckLogs(offline=True):
        coordinator.error(message)
    with pytest.raises(AssertionError, match="503"), CheckLogs():
        coordinator.error(message)


async def test_frontend_keeps_an_existing_panel(hass):
    """Frontend data can outlive integration registration across reloads."""
    assert await async_setup_component(hass, "frontend", {})
    from homeassistant.components import frontend

    frontend.async_register_built_in_panel(
        hass, "custom", frontend_url_path=PANEL_URL_PATH, require_admin=True
    )
    existing = hass.data["frontend_panels"][PANEL_URL_PATH]
    await async_register_frontend(hass)
    assert hass.data[DOMAIN][DATA_FRONTEND_REGISTERED]
    assert hass.data["frontend_panels"][PANEL_URL_PATH] is existing
