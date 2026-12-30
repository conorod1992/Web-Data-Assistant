"""Shared source coordinator for Web Data Assistant."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .client import WebDataClient, WebDataConnectionError, WebDataError, dated_url
from .const import (
    CONF_ENTITIES,
    CONF_FAILURE_MODE,
    CONF_HEADERS,
    CONF_METHOD,
    CONF_PAYLOAD,
    CONF_SCAN_INTERVAL,
    CONF_SOURCE_TYPE,
    CONF_URL,
    CONF_VERIFY_SSL,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DOMAIN,
    FAILURE_KEEP_READING,
    METHOD_GET,
    SOURCE_JSON,
)
from .extraction import extract_html_entities, extract_json_entities
from .models import ExtractionResult, WebDataEntityConfig

_LOGGER = logging.getLogger(__name__)


class WebDataCoordinator(DataUpdateCoordinator[ExtractionResult]):
    """Fetch a source once and update all entities backed by that source."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Initialise a source coordinator."""
        self.entry = entry
        self.client = WebDataClient(hass)
        self.last_successful_update: datetime | None = None
        # Kept off entity state so unchanged polls do not create Recorder writes.
        self.last_checked: datetime | None = None
        self.last_source_error: str | None = None
        self._failures = 0
        self._previous_errors: set[str] = set()
        self._formats: dict[str, str] = {}
        self.retained_since: dict[str, datetime] = {}
        self._issues: set[str] = set()
        self._last_url: str | None = None
        entry.async_on_unload(self._clear_issues)
        self._etag: str | None = None
        self._last_modified: str | None = None

        interval_minutes = int(
            entry.options.get(
                CONF_SCAN_INTERVAL,
                entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
            )
        )
        self.retry_at: datetime | None = None
        self.manual_retry_at: datetime | None = None
        # A chain of revisions caused solely by number-format learning.
        # Each reading learns at most once in this coordinator's lifetime.
        self.format_updates: dict[str, tuple[str, set[str]]] = {}
        self._limited = 0
        self._interval = timedelta(minutes=max(1, interval_minutes))
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=f"{entry.title} source",
            always_update=False,
            update_interval=self._interval,
        )

    @property
    def entity_configs(self) -> list[WebDataEntityConfig]:
        """Return stored entity extraction definitions."""
        raw_entities = self.entry.data.get(CONF_ENTITIES, [])
        return [WebDataEntityConfig.from_dict(item) for item in raw_entities]

    @callback
    def _clear_issues(self) -> None:
        for key in tuple(self._issues):
            self._set_issue(key, False)

    @callback
    def _set_issue(self, key: str, active: bool) -> None:
        """One repair warning per category, with no request or response content."""
        if active == (key in self._issues):
            return
        issue_id = f"{self.entry.entry_id}_{key}"
        if active:
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                issue_id,
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key=key,
                translation_placeholders={"source": self.entry.title},
            )
            self._issues.add(key)
        else:
            ir.async_delete_issue(self.hass, DOMAIN, issue_id)
            self._issues.discard(key)

    def _checked(self, result: ExtractionResult) -> ExtractionResult:
        """A 304 confirms the same readings, including any persisting failures."""
        broken = set(result.extraction_errors)
        self._set_issue("extraction_failed", bool(self._previous_errors & broken))
        self._previous_errors = broken
        self._formats.update(result.number_formats)
        # A successful request must not restart the age limit of a broken sibling.
        self.retained_since = {k: t for k, t in self.retained_since.items() if k in broken}
        mode = self.entry.options.get(CONF_FAILURE_MODE, self.entry.data.get(CONF_FAILURE_MODE))
        if mode == FAILURE_KEEP_READING and self.data is not None and result is not self.data:
            for key in broken:
                if self.data.values.get(key) is not None:
                    self.retained_since.setdefault(key, self.last_successful_update)
                    result.values[key] = self.data.values[key]
                    if key in self.data.attributes:
                        result.attributes[key] = self.data.attributes[key]
        self.last_successful_update = dt_util.utcnow()
        self.last_source_error = None
        return result

    async def _async_update_data(self) -> ExtractionResult:
        """Fetch and extract all configured values."""
        now = dt_util.utcnow()
        if self.retry_at and now < self.retry_at:
            self.update_interval = self.retry_at - now
            raise UpdateFailed(self.last_source_error)
        self.retry_at = self.manual_retry_at = None
        self.update_interval = self._interval
        self.last_checked = now
        original = self.entry.data
        source_type = self.entry.data[CONF_SOURCE_TYPE]
        method = self.entry.data.get(CONF_METHOD, METHOD_GET)
        url = dated_url(self.entry.data[CONF_URL])
        conditional_get = str(method).upper() == METHOD_GET
        if url != self._last_url:
            self._etag = self._last_modified = None
        try:
            response = await self.client.async_fetch(
                url,
                body_format=self.entry.data.get("body_format", "auto"),
                method=method,
                headers=self.entry.data.get(CONF_HEADERS),
                payload=self.entry.data.get(CONF_PAYLOAD),
                verify_ssl=self.entry.data.get(CONF_VERIFY_SSL, True),
                parse_json=source_type == SOURCE_JSON,
                etag=self._etag if conditional_get else None,
                last_modified=self._last_modified if conditional_get else None,
            )
        except WebDataError as err:
            if isinstance(err, WebDataConnectionError) and err.status == 429:
                self._limited += 1
                delay = min(self._interval * 2 ** min(self._limited, 10), timedelta(hours=24))
                self.update_interval = max(
                    self._interval, delay, timedelta(seconds=min(err.retry_after or 0, 86400))
                )
                self.retry_at = dt_util.utcnow() + self.update_interval
                self.manual_retry_at = dt_util.utcnow() + timedelta(seconds=30)
            else:
                self._limited = 0
            self._failures += 1
            self._set_issue(
                "source_down",
                self._failures >= 3
                or bool(self.retry_at and self.update_interval >= timedelta(days=1)),
            )
            # HA suppresses listener updates on consecutive failures. Publish
            # a changed reason while keeping identical failures quiet.
            changed = not self.last_update_success and self.last_source_error != str(err)
            self.last_source_error = str(err)
            if changed:
                self.async_update_listeners()
            raise UpdateFailed(str(err)) from err

        self._limited = 0
        self._last_url = url
        self._failures = 0
        self._set_issue("source_down", False)
        if response.not_modified:
            if self.data is None:
                self.last_source_error = "Source returned HTTP 304 before any data was loaded"
                raise UpdateFailed(self.last_source_error)
            self._etag = response.etag or self._etag
            self._last_modified = response.last_modified or self._last_modified
            return self._checked(self.data)

        if conditional_get:
            self._etag = response.etag
            self._last_modified = response.last_modified
        else:
            self._etag = None
            self._last_modified = None

        entity_configs = self.entity_configs
        for config in entity_configs:
            config.number_format = self._formats.get(config.key, config.number_format)
        is_json = source_type == SOURCE_JSON
        result = await self.hass.async_add_executor_job(
            extract_json_entities if is_json else extract_html_entities,
            response.json_data if is_json else response.text,
            entity_configs,
            dt_util.DEFAULT_TIME_ZONE,
        )
        # Persist only newly learned punctuation. Never rewrite a concurrent edit.
        if (
            result.number_formats
            and self.entry.data is original
            and self.hass.config_entries.async_get_entry(self.entry.entry_id) is self.entry
        ):
            rows = [
                {**row, "number_format": result.number_formats[row["key"]]}
                if row["key"] in result.number_formats
                else row
                for row in original[CONF_ENTITIES]
            ]
            before = self.entry.modified_at.isoformat()
            self.hass.config_entries.async_update_entry(
                self.entry, data={**original, CONF_ENTITIES: rows}
            )
            after = self.entry.modified_at.isoformat()
            self.format_updates[before] = (after, set(result.number_formats))
        return self._checked(result)

    def value_for(self, key: str) -> Any | None:
        """Return the most recent successfully extracted value for an entity."""
        if self.data is None:
            return None
        return self.data.values.get(key)

    def attributes_for(self, key: str) -> dict[str, Any]:
        """Return the most recent extracted JSON attributes for an entity."""
        if self.data is None:
            return {}
        return self.data.attributes.get(key, {})

    def extraction_error_for(self, key: str) -> str | None:
        """Return the latest extraction error for an entity."""
        if self.data is None:
            return None
        return self.data.extraction_errors.get(key)
