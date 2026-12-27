"""Config flow for Freeview EPG: pick the region, suggested from Home Assistant's location."""
from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import FreeviewApi
from .const import CONF_NID, CONF_REGION, DEFAULT_NID, DOMAIN

CONF_POSTCODE = "postcode"


async def detect_region(hass: HomeAssistant) -> tuple[int, str] | None:
    """Freeview region for Home Assistant's home location."""
    if not hass.config.latitude and not hass.config.longitude:
        return None
    api = FreeviewApi(async_get_clientsession(hass))
    return await api.network(lat=round(hass.config.latitude, 3), lon=round(hass.config.longitude, 3))


async def _resolve(hass: HomeAssistant, user_input: dict[str, Any]) -> tuple[int, str] | None:
    """A postcode wins over a typed region number."""
    postcode = "".join(str(user_input.get(CONF_POSTCODE) or "").split()).upper()
    if postcode:
        return await FreeviewApi(async_get_clientsession(hass)).network(postcode=postcode)
    return int(user_input[CONF_NID]), str(user_input[CONF_NID])


def _schema(nid: int) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(CONF_NID, default=nid): vol.Coerce(int),
            vol.Optional(CONF_POSTCODE): str,
        }
    )


class FreeviewEpgConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1
    MINOR_VERSION = 2

    def __init__(self) -> None:
        self._found: tuple[int, str] | None = None

    @staticmethod
    @callback
    def async_get_options_flow(entry: ConfigEntry) -> OptionsFlow:
        return FreeviewEpgOptionsFlow()

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            found = await _resolve(self.hass, user_input)
            if found is None:
                errors[CONF_POSTCODE] = "postcode"
            else:
                nid, region = found
                if self._found and self._found[0] == nid:
                    region = self._found[1]
                return self.async_create_entry(title="Freeview EPG", data={CONF_NID: nid, CONF_REGION: region})
        if self._found is None:
            self._found = await detect_region(self.hass)
        nid, region = self._found or (DEFAULT_NID, "London")
        return self.async_show_form(
            step_id="user",
            data_schema=_schema(nid),
            errors=errors,
            description_placeholders={"region": region if self._found else "not found, so London is suggested"},
        )

    async def async_step_import(self, import_data: dict[str, Any]) -> ConfigFlowResult:
        nid, region = await detect_region(self.hass) or (DEFAULT_NID, "London")
        return self.async_create_entry(title="Freeview EPG", data={CONF_NID: nid, CONF_REGION: region})


class FreeviewEpgOptionsFlow(OptionsFlow):
    """Change the region later. Saving reloads the integration, which fetches the new region."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        entry = self.config_entry
        if user_input is not None:
            found = await _resolve(self.hass, user_input)
            if found is None:
                errors[CONF_POSTCODE] = "postcode"
            else:
                nid, region = found
                if nid == entry.data.get(CONF_NID):
                    region = entry.data.get(CONF_REGION, region)
                self.hass.config_entries.async_update_entry(entry, data={**entry.data, CONF_NID: nid, CONF_REGION: region})
                return self.async_create_entry(data={})
        return self.async_show_form(
            step_id="init",
            data_schema=_schema(int(entry.data.get(CONF_NID, DEFAULT_NID))),
            errors=errors,
            description_placeholders={"region": str(entry.data.get(CONF_REGION, ""))},
        )
