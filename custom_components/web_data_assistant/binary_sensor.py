"""Native on/off entities with shared extraction and offline retention."""

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from . import WebDataAssistantConfigEntry
from .entity import WebDataEntity


async def async_setup_entry(
    hass: HomeAssistant,
    entry: WebDataAssistantConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up native binary sensors from the shared coordinator."""
    async_add_entities(
        WebBinarySensor(entry.runtime_data, entry, config)
        for config in entry.runtime_data.entity_configs
        if config.platform == "binary_sensor"
    )


class WebBinarySensor(WebDataEntity, BinarySensorEntity, RestoreEntity):
    """An on/off reading from a web source."""

    @property
    def device_class(self) -> BinarySensorDeviceClass | None:
        return (
            BinarySensorDeviceClass(self._config.device_class)
            if self._config.device_class
            else None
        )

    @property
    def is_on(self) -> bool | None:
        return self._effective_raw_value()
