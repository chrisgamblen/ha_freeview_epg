"""One status sensor: when the guide last updated, and how far ahead it reaches."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_NID, CONF_REGION, DOMAIN
from .coordinator import FreeviewCoordinator


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    async_add_entities([FreeviewStatusSensor(entry.runtime_data)])


def _ts(value: float | None) -> datetime | None:
    return datetime.fromtimestamp(value, tz=UTC) if value else None


class FreeviewStatusSensor(CoordinatorEntity[FreeviewCoordinator], SensorEntity):
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_icon = "mdi:television-guide"
    _attr_name = "Freeview EPG"
    _attr_has_entity_name = False

    def __init__(self, coordinator: FreeviewCoordinator) -> None:
        super().__init__(coordinator)
        entry = coordinator.config_entry
        self._attr_unique_id = f"{entry.entry_id}_status"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="Freeview EPG",
            manufacturer="Freeview",
            entry_type=DeviceEntryType.SERVICE,
        )

    @property
    def available(self) -> bool:
        # Saved listings keep the guide working through an outage, so the sensor stays available;
        # last_error says what went wrong.
        return self.coordinator.last_success is not None

    @property
    def native_value(self) -> datetime | None:
        return _ts(self.coordinator.last_success)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        entry = self.coordinator.config_entry
        stats = self.coordinator.stats()
        return {
            "region": entry.data.get(CONF_REGION),
            "nid": entry.data.get(CONF_NID),
            "channels": stats["channels"],
            "programmes": stats["programmes"],
            "listings_until": _ts(stats["listings_until"]),
            "last_error": self.coordinator.last_error,
        }
