"""Sensor platform for Web Data Assistant."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import (
    RestoreSensor,
    SensorDeviceClass,
    SensorStateClass,
)
from homeassistant.const import MAX_LENGTH_STATE_STATE
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import WebDataAssistantConfigEntry
from .const import (
    LONG_TEXT_ATTRIBUTE_ONLY,
    LONG_TEXT_UNAVAILABLE,
    VALUE_DATE,
    VALUE_TIMESTAMP,
)
from .coordinator import WebDataCoordinator
from .entity import WebDataEntity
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
    async_add_entities(
        WebDataSensor(coordinator, entry, entity_config)
        for entity_config in coordinator.entity_configs
        if entity_config.platform == "sensor"
    )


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
        elif config.device_class:
            self._attr_device_class = SensorDeviceClass(config.device_class)
        if config.state_class:
            self._attr_state_class = SensorStateClass(config.state_class)

    async def _restore_native(self, state: State) -> Any:
        """Never pass a user-converted HA display reading back as a native value."""
        stored = await self.async_get_last_sensor_data()
        if stored is not None:
            if stored.native_unit_of_measurement != self._config.unit:
                raise ValueError("Native unit changed")
            return convert_value(stored.native_value, self._config)
        # Pre-0.6 installations only have display states. Refuse mismatched units.
        if state.attributes.get("unit_of_measurement") != self._config.unit:
            raise ValueError("Display unit differs from native unit")
        return convert_value(state.attributes.get("full_value", state.state), self._config)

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
