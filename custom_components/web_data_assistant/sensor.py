"""Sensor platform for Web Data Assistant."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

from homeassistant.components.sensor import (
    RestoreSensor,
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.components.sensor.const import DEVICE_CLASS_UNITS
from homeassistant.const import MAX_LENGTH_STATE_STATE, EntityCategory
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from . import WebDataAssistantConfigEntry
from .const import (
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_UNAVAILABLE,
    VALUE_DATE,
    VALUE_TIMESTAMP,
)
from .coordinator import WebDataCoordinator
from .entity import WebDataEntity, source_device
from .models import WebDataEntityConfig
from .values import convert_value


def _truncate_state(value: Any) -> Any:
    """Keep text states within Home Assistant's 255-character state limit."""
    if not isinstance(value, str) or len(value) <= MAX_LENGTH_STATE_STATE:
        return value
    return f"{value[: MAX_LENGTH_STATE_STATE - 1]}…"


async def async_setup_entry(
    hass: HomeAssistant,
    entry: WebDataAssistantConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up Web Data Assistant sensors for a config entry."""
    coordinator = entry.runtime_data
    sensors = [
        WebDataSensor(coordinator, entry, entity_config)
        for entity_config in coordinator.entity_configs
        if entity_config.platform == "sensor"
    ]
    async_add_entities([*sensors, SourceStatusSensor(coordinator, entry)])


class SourceStatusSensor(CoordinatorEntity[WebDataCoordinator], SensorEntity):
    """Report errors while HA suppresses unavailable readings' extra attributes."""

    _attr_has_entity_name = True
    _attr_translation_key = "source_status"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_options = ["ok", "source_error", "extraction_error"]

    def __init__(self, coordinator: WebDataCoordinator, entry: WebDataAssistantConfigEntry):
        super().__init__(coordinator)
        # Reading IDs use an underscore separator, including for user-supplied keys.
        self._attr_unique_id = f"{entry.entry_id}:source_status"
        self._attr_device_info = source_device(entry)

    @property
    def available(self) -> bool:
        """A failed refresh is a valid status."""
        return True

    @property
    def native_value(self) -> str:
        if not self.coordinator.last_update_success:
            return "source_error"
        if self.coordinator.data and self.coordinator.data.extraction_errors:
            return "extraction_error"
        return "ok"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Keep private selector and path details in the admin panel only."""
        if self.native_value == "source_error":
            return {"source_error": self.coordinator.last_source_error or "Request failed."}
        if self.native_value == "extraction_error":
            return {
                "extraction_error": "Check the path, selector or value type in Web Data Assistant.",
                "affected_sensors": [
                    config.name
                    for config in self.coordinator.entity_configs
                    if self.coordinator.extraction_error_for(config.key)
                ],
            }
        return {}


class WebDataSensor(WebDataEntity, RestoreSensor):
    """One typed state or aggregate JSON object extracted from a source."""

    def __init__(
        self,
        coordinator: WebDataCoordinator,
        entry: WebDataAssistantConfigEntry,
        config: WebDataEntityConfig,
    ) -> None:
        super().__init__(coordinator, entry, config)
        self._attr_native_unit_of_measurement = config.unit
        if config.value_type in (VALUE_DATE, VALUE_TIMESTAMP):
            self._attr_device_class = SensorDeviceClass(config.value_type)
        elif config.device_class and config.device_class in SensorDeviceClass:
            # Older versions could store a temperature without a unit. Keep
            # its reading usable and wait for a valid unit before converting it.
            units = DEVICE_CLASS_UNITS.get(config.device_class)
            if units is None or config.unit in units:
                self._attr_device_class = SensorDeviceClass(config.device_class)
        if config.state_class and config.state_class in SensorStateClass:
            self._attr_state_class = SensorStateClass(config.state_class)

    async def _restore_native(self, state: State) -> Any:
        """Never pass a user-converted HA display reading back as a native value."""
        native = replace(
            self._config,
            date_format="iso",
            time_format="auto",
            number_index=None,
            pence=False,
            decimals=None,
        )
        stored = await self.async_get_last_sensor_data()
        if stored is not None:
            if stored.native_unit_of_measurement != self._config.unit:
                raise ValueError("Native unit changed")
            return convert_value(stored.native_value, native)
        # Pre-0.6 installations only have display states. Refuse mismatched units.
        if state.attributes.get("unit_of_measurement") != self._config.unit:
            raise ValueError("Display unit differs from native unit")
        return convert_value(state.attributes.get("full_value", state.state), native)

    @property
    def native_value(self) -> Any:
        """Return the latest state while applying the configured long-text policy."""
        value = self._coerced_value()
        if not isinstance(value, str) or len(value) <= MAX_LENGTH_STATE_STATE:
            return value

        policy = self._long_text_policy()
        if policy == LONG_TEXT_ATTRIBUTE_ONLY:
            return "Loaded"
        if policy == LONG_TEXT_UNAVAILABLE:
            return value[:MAX_LENGTH_STATE_STATE]
        return _truncate_state(value)
