"""Source invariants that must hold even when saving an offline edit."""

from unittest.mock import patch

import pytest

from custom_components.web_data_assistant.models import WebDataEntityConfig
from custom_components.web_data_assistant.source import check_config, source_data


@pytest.mark.parametrize(
    ("kind", "fields", "error"),
    [
        ("json", {"attribute": "href"}, "HTML fields"),
        ("json", {"path": "/x", "on_words": ["Available"]}, "Custom words"),
        ("json", {"path": "/x", "value_type": "binary", "off_words": ["OPEN"]}, "different"),
        ("json", {"path": "/x", "time_format": "unix"}, "timestamp format"),
        ("json", {"path": "/x", "date_format": "month_first"}, "date order"),
        ("json", {"embedded_path": ""}, "HTML fields"),
        ("json", {"expected_match_count": 1}, "match-count"),
        ("json", {"attributes": {"x": "/x"}, "value_type": "json"}, "JSON state path"),
        ("json", {"attributes": {"x": "/x"}, "operation": "first"}, "JSON array"),
        ("json", {"attributes": {"x": "/x"}, "unit": "kg"}, "state path"),
        ("json", {"path": "/x", "optional_attributes": ["rain"]}, "Optional attributes"),
        ("json", {"path": "/x", "operation": "min"}, "numeric sensor"),
        ("json", {"path": "/x", "operation": "first", "filter_path": "/town"}, "both parts"),
        ("json", {"path": "/x", "filter_value": "Dublin"}, "both parts"),
        ("json", {"path": "/x", "item_path": "/name"}, "list operation"),
        (
            "json",
            {"path": "/x", "item_path": "/n", "operation": "count", "value_type": "number"},
            "result path",
        ),
        (
            "json",
            {"path": "/x", "value_type": "binary", "device_class": "temperature"},
            "binary sensor",
        ),
        ("json", {"path": "/x", "value_type": "number", "state_class": "sum"}, "statistics"),
        ("json", {"path": "/x", "value_type": "binary", "unit": "kg"}, "Choose Number"),
        ("scrape", {"selector": "p", "attributes": {"x": "/x"}}, "JSON attributes"),
        ("scrape", {}, "missing its selector"),
        ("scrape", {"selector": "p", "index": -1}, "non-negative"),
        ("scrape", {"selector": "p", "expected_match_count": 1, "index": 1}, "below"),
        ("scrape", {"selector": "p", "expected_match_count": 1, "operation": "last"}, "Dynamic"),
        ("scrape", {"selector": "p", "value_type": "json"}, "full JSON"),
        (
            "scrape",
            {"selector": "p", "attribute": "title", "embedded_path": "/title"},
            "or embedded",
        ),
        ("scrape", {"selector": "p", "operation": "last", "item_path": "/n"}, "list operation"),
    ],
)
async def test_reject_inconsistent_offline_settings(hass, kind, fields, error):
    with patch("custom_components.web_data_assistant.source.WebDataClient") as client:
        with pytest.raises(ValueError, match=error):
            await check_config(
                hass,
                {
                    "source_type": kind,
                    "entities": [{"key": "x", "name": "X", **fields}],
                },
            )
        client.assert_not_called()


@pytest.mark.parametrize("device", ["window", "door", "motion"])
async def test_binary_class_is_checked_against_binary_platform(hass, device):
    await check_config(
        hass,
        {
            "source_type": "json",
            "entities": [
                {
                    "key": "x",
                    "name": "X",
                    "path": "/x",
                    "value_type": "binary",
                    "device_class": device,
                }
            ],
        },
    )


def test_persistence_round_trip_keeps_request_policy_and_item_paths():
    entity = {
        "key": "x",
        "name": "Temperature",
        "path": "/towns",
        "value_type": "number",
        "attributes": {"rain": "/rain"},
        "optional_attributes": ["rain"],
        "number_format": "decimal_comma",
        "unit": "°C",
        "device_class": "temperature",
        "state_class": "measurement",
        "operation": "first",
        "item_path": "/temp",
        "filter_path": "/name",
        "filter_value": "Dublin",
    }
    config = WebDataEntityConfig.from_dict(entity)
    copied = config.as_dict()
    assert copied == entity
    copied["attributes"].clear()
    copied["optional_attributes"].clear()
    assert config.as_dict() == entity
    post = {
        "source_name": "Weather",
        "source_type": "json",
        "url": "https://example.test",
        "method": "POST",
        "payload": '{"town":"Dublin"}',
        "body_format": "json",
        "failure_mode": "keep_last",
        "max_stale_minutes": 5,
        "entities": [entity],
    }
    assert source_data(post) == {
        **post,
        "headers": {},
        "verify_ssl": True,
        "scan_interval": 5,
        "long_text_policy": "truncate",
    }
    assert "max_stale_minutes" not in source_data({**post, "failure_mode": "unavailable"})


def test_legacy_html_config_preserves_attribute_and_match_guard():
    fields = {
        "key": "x",
        "name": "Link",
        "selector": "a",
        "index": 1,
        "attribute": "href",
        "value_type": "text",
        "expected_match_count": 3,
        "long_text_policy": "attribute_only",
    }
    assert WebDataEntityConfig.from_dict(fields).as_dict() == fields
