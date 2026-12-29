"""Regression tests for the CI checks that protect fresh installs."""

import json
import logging

import pytest
from homeassistant.components import frontend
from homeassistant.setup import async_setup_component

from ci.check_coverage import check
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
    message = "Error fetching Local weather source data: Source returned HTTP 503"
    with CheckLogs(offline=True):
        coordinator.error(message)
    with pytest.raises(AssertionError, match="503"), CheckLogs():
        coordinator.error(message)


async def test_frontend_keeps_an_existing_panel(hass):
    """Frontend data can outlive integration registration across reloads."""
    assert await async_setup_component(hass, "frontend", {})
    frontend.async_register_built_in_panel(
        hass, "custom", frontend_url_path=PANEL_URL_PATH, require_admin=True
    )
    existing = hass.data["frontend_panels"][PANEL_URL_PATH]
    await async_register_frontend(hass)
    assert hass.data[DOMAIN][DATA_FRONTEND_REGISTERED]
    assert hass.data["frontend_panels"][PANEL_URL_PATH] is existing


def test_config_flow_coverage_is_independent_of_global_totals(tmp_path, monkeypatch):
    """A missing setup branch must fail the gate even at 99.99% overall."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", "results.md")
    module = tmp_path / "custom_components/web_data_assistant/config_flow.py"
    module.parent.mkdir(parents=True)
    module.touch()
    report = tmp_path / "coverage/python/coverage.json"
    report.parent.mkdir(parents=True)
    totals = {
        "covered_lines": 10000,
        "num_statements": 10000,
        "covered_branches": 9999,
        "num_branches": 10000,
    }
    data = {
        "meta": {"branch_coverage": True},
        "totals": totals,
        "files": {str(module): {"summary": {**totals, "covered_branches": 79, "num_branches": 80}}},
    }
    report.write_text(json.dumps(data))
    with pytest.raises(SystemExit, match="config_flow.py branches"):
        check("python")
    assert "79/80" in (tmp_path / "results.md").read_text()


def test_frontend_coverage_rejects_missing_modules_and_rounded_scores(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", "results.md")
    module = tmp_path / "frontend/extra.js"
    module.parent.mkdir()
    module.touch()
    report = tmp_path / "coverage/browser/coverage-summary.json"
    report.parent.mkdir(parents=True)
    totals = {
        name: {"total": 100000, "covered": 100000}
        for name in ("lines", "statements", "functions", "branches")
    }
    report.write_text(json.dumps({"total": totals}))
    with pytest.raises(ValueError, match="Unmeasured source"):
        check("browser")
    totals["statements"]["covered"] -= 1
    report.write_text(json.dumps({"total": totals, str(module): totals}))
    with pytest.raises(SystemExit, match="Frontend statements"):
        check("browser")
