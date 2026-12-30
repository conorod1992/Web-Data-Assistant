"""Shared web entity availability, retention, diagnostics and restore metadata."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, override

from homeassistant.components.sensor import SensorExtraStoredData
from homeassistant.const import MAX_LENGTH_STATE_STATE, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import State, callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from . import WebDataAssistantConfigEntry
from .const import (
    CONF_FAILURE_MODE,
    CONF_LONG_TEXT_POLICY,
    CONF_MAX_STALE_MINUTES,
    DEFAULT_LONG_TEXT_POLICY,
    DOMAIN,
    FAILURE_KEEP_READING,
    FAILURE_UNAVAILABLE,
    LONG_TEXT_TRUNCATE,
    LONG_TEXT_UNAVAILABLE,
    VALUE_JSON,
)
from .coordinator import WebDataCoordinator
from .models import WebDataEntityConfig
from .values import attribute_names, convert_value


def source_device(entry: WebDataAssistantConfigEntry) -> DeviceInfo:
    """Group readings and the diagnostic entity under the same source."""
    return DeviceInfo(
        entry_type=DeviceEntryType.SERVICE,
        identifiers={(DOMAIN, entry.entry_id)},
        name=entry.title,
        manufacturer="Web Data Assistant",
        model="Web data source",
    )


@dataclass
class WebRestoreData(SensorExtraStoredData):
    """Keep freshness in HA's private restore store, outside recorded attributes."""

    last_success: str | None
    kind: str

    def as_dict(self) -> dict[str, Any]:
        return {**super().as_dict(), "last_success": self.last_success, "kind": self.kind}


class WebDataEntity(CoordinatorEntity[WebDataCoordinator]):
    """Coordinate the same failure and stale-value rules on both platforms."""

    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: WebDataCoordinator,
        entry: WebDataAssistantConfigEntry,
        config: WebDataEntityConfig,
    ) -> None:
        """Initialise the sensor."""
        super().__init__(coordinator)
        self._entry = entry
        self._config = config
        self._restored_value: Any | None = None
        self._restored_attributes: dict[str, Any] = {}
        self._has_restored_value = False
        self._restored_last_successful_update: datetime | None = None
        self._cancel_stale_timer: Callable[[], None] | None = None
        self._attr_name = None if config.name == entry.title else config.name
        self._attr_unique_id = f"{entry.entry_id}_{config.key}"
        self._attr_device_info = source_device(entry)

    def _live_value_available(self) -> bool:
        """Return whether the coordinator currently retains this entity's value."""
        return (
            self.coordinator.data is not None and self._config.key in self.coordinator.data.values
        )

    def _effective_raw_value(self) -> Any | None:
        """Return live retained data first, then a restored startup value."""
        if self._live_value_available():
            return self.coordinator.value_for(self._config.key)
        if self._has_restored_value:
            return self._restored_value
        return None

    def _effective_json_attributes(self) -> dict[str, Any]:
        """Return live aggregate JSON attributes or restored startup attributes."""
        if self._live_value_available():
            return self.coordinator.attributes_for(self._config.key)
        return self._restored_attributes

    def _effective_last_successful_update(self) -> datetime | None:
        """Return the timestamp associated with the retained value."""
        if self._live_value_available():
            return self.coordinator.retained_since.get(
                self._config.key, self.coordinator.last_successful_update
            )
        return self._restored_last_successful_update

    def _failure_mode(self) -> str:
        """Return the effective source-failure mode."""
        return self._entry.options.get(
            CONF_FAILURE_MODE,
            self._entry.data.get(CONF_FAILURE_MODE, FAILURE_UNAVAILABLE),
        )

    def _long_text_policy(self) -> str:
        """Return the effective long-text policy for this entity."""
        return self._config.long_text_policy or self._entry.options.get(
            CONF_LONG_TEXT_POLICY,
            self._entry.data.get(CONF_LONG_TEXT_POLICY, DEFAULT_LONG_TEXT_POLICY),
        )

    def _max_stale_minutes(self) -> int | None:
        """Return the configured retained-value age limit, if any."""
        value = self._entry.options.get(
            CONF_MAX_STALE_MINUTES,
            self._entry.data.get(CONF_MAX_STALE_MINUTES),
        )
        return int(value) if value else None

    def _coerced_value(self) -> Any:
        """Extraction already validated the native type."""
        if self._config.value_type == VALUE_JSON and self._effective_raw_value() is not None:
            return "Loaded"
        return self._effective_raw_value()

    @property
    def extra_restore_state_data(self) -> WebRestoreData:
        last_success = self._effective_last_successful_update()
        return WebRestoreData(
            None if self._config.value_type == VALUE_JSON else self._effective_raw_value(),
            self._config.unit,
            last_success.isoformat() if last_success else None,
            self._config.value_type,
        )

    async def _restore_native(self, state: State) -> Any:
        """Binary fallback for entries without native sensor data."""
        return convert_value(state.state, self._config)

    def _is_overlong_text(self) -> bool:
        """Return whether the current state value exceeds HA's state limit."""
        value = self._coerced_value()
        return isinstance(value, str) and len(value) > MAX_LENGTH_STATE_STATE

    @callback
    def _cancel_stale_expiry(self) -> None:
        """Cancel a previously scheduled stale deadline."""
        if self._cancel_stale_timer is not None:
            self._cancel_stale_timer()
            self._cancel_stale_timer = None

    @callback
    def _schedule_stale_expiry(self) -> None:
        """Schedule a state write at the exact retained-value stale deadline."""
        self._cancel_stale_expiry()

        if self._fresh():
            return
        if self._failure_mode() == FAILURE_UNAVAILABLE:
            return
        if not self._live_value_available() and not self._has_restored_value:
            return
        max_stale = self._max_stale_minutes()
        last_success = self._effective_last_successful_update()
        if max_stale is None or last_success is None:
            return

        expires = last_success + timedelta(minutes=max_stale)
        if expires <= dt_util.utcnow():
            return
        self._cancel_stale_timer = async_track_point_in_utc_time(
            self.hass,
            self._handle_stale_deadline,
            expires,
        )

    @callback
    def _handle_stale_deadline(self, now: datetime) -> None:
        """Write state when a retained value crosses its age limit."""
        self._cancel_stale_timer = None
        self.async_write_ha_state()

    @override
    @callback
    def _handle_coordinator_update(self) -> None:
        """Reschedule stale handling whenever the source refreshes."""
        if self._live_value_available():
            self._has_restored_value = False
            self._restored_attributes = {}
        self._schedule_stale_expiry()
        super()._handle_coordinator_update()

    @override
    async def async_added_to_hass(self) -> None:
        """Restore retained state and aggregate attributes after an offline restart."""
        await super().async_added_to_hass()
        self.async_on_remove(self._cancel_stale_expiry)

        if self._failure_mode() == FAILURE_UNAVAILABLE or self._live_value_available():
            self._schedule_stale_expiry()
            return

        last_state = await self.async_get_last_state()
        if last_state is None or last_state.state in {STATE_UNKNOWN, STATE_UNAVAILABLE}:
            self._schedule_stale_expiry()
            return

        extra = await self.async_get_last_extra_data()
        metadata = extra.as_dict() if extra else {}
        if metadata.get("kind", self._config.value_type) != self._config.value_type:
            return
        try:
            if self._config.value_type == VALUE_JSON:
                self._restored_value = last_state.attributes["data"]
            else:
                self._restored_value = await self._restore_native(last_state)
        except (KeyError, TypeError, ValueError):
            return
        self._has_restored_value = True
        self._restored_attributes = {
            name: last_state.attributes[name]
            for name in attribute_names(self._config).values()
            if name in last_state.attributes
        }
        restored_timestamp = metadata.get("last_success") or last_state.attributes.get(
            "last_successful_update"
        )
        # A legacy or damaged timestamp can be naive or calendar-invalid.
        # Use the same HA timestamp fallback as for missing restore metadata.
        self._restored_last_successful_update = last_state.last_updated
        if isinstance(restored_timestamp, str):
            try:
                parsed = dt_util.parse_datetime(restored_timestamp)
            except ValueError:
                parsed = None
            if parsed is not None and parsed.tzinfo is not None:
                self._restored_last_successful_update = parsed
        self._schedule_stale_expiry()

    def _fresh(self) -> bool:
        return self.coordinator.last_update_success and not self.coordinator.extraction_error_for(
            self._config.key
        )

    @property
    def available(self) -> bool:
        """Apply extraction, long-text and source-failure behaviour."""
        if (
            self.coordinator.extraction_error_for(self._config.key)
            and self._failure_mode() != FAILURE_KEEP_READING
        ):
            return False
        if self._is_overlong_text() and self._long_text_policy() == LONG_TEXT_UNAVAILABLE:
            return False

        if self._fresh():
            return self._live_value_available()

        if self._failure_mode() == FAILURE_UNAVAILABLE:
            return False
        if not self._live_value_available() and not self._has_restored_value:
            return False

        max_stale = self._max_stale_minutes()
        if max_stale is None:
            return True

        last_successful_update = self._effective_last_successful_update()
        if last_successful_update is None:
            return False

        age = dt_util.utcnow() - last_successful_update
        return age < timedelta(minutes=max_stale)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Expose selected JSON attributes, source health and full long text."""
        attributes: dict[str, Any] = dict(self._effective_json_attributes())
        attributes["source_available"] = self.coordinator.last_update_success

        raw_value = self._effective_raw_value()
        if self._config.value_type == VALUE_JSON:
            attributes["data"] = raw_value
        elif self._is_overlong_text():
            attributes["full_value"] = raw_value
            attributes["state_truncated"] = self._long_text_policy() == LONG_TEXT_TRUNCATE

        last_successful_update = self._effective_last_successful_update()
        if last_successful_update is not None and not self._fresh():
            attributes["last_successful_update"] = last_successful_update.isoformat()
        if self.coordinator.last_source_error:
            attributes["source_error"] = self.coordinator.last_source_error
        if extraction_error := self.coordinator.extraction_error_for(self._config.key):
            attributes["extraction_error"] = (
                "Showing an earlier reading. Check Web Data Assistant."
                if self._failure_mode() == FAILURE_KEEP_READING
                else extraction_error
            )
        return attributes
