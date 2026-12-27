"""Freeview EPG: the UK Freeview TV guide for Home Assistant.

A background updater keeps the configured region's guide in memory and on disk
(see coordinator.py). Cards read it over the websocket (freeview_epg/guide and
freeview_epg/synopsis); GET /api/freeview_epg stays for older cards.

The integration also serves the custom:freeview-epg-card dashboard card and
loads it on every dashboard, so no Lovelace resource needs adding by hand.
"""
from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

import voluptuous as vol
from aiohttp import web

from homeassistant.components import websocket_api
from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.config_entries import SOURCE_IMPORT, ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv

from .const import CARD_URL, CONF_NID, CONF_REGION, DEFAULT_NID, DOMAIN, MAX_WINDOW, VERSION
from .coordinator import FreeviewCoordinator

_LOGGER = logging.getLogger(__name__)

CARD_PATH = Path(__file__).parent / "frontend" / "freeview-epg-card.js"
PLATFORMS = [Platform.SENSOR]
CONFIG_SCHEMA = cv.empty_config_schema(DOMAIN)

type FreeviewConfigEntry = ConfigEntry[FreeviewCoordinator]


def _coordinator(hass: HomeAssistant) -> FreeviewCoordinator | None:
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        return entry.runtime_data
    return None


def _clamp(start: int | None, end: int | None) -> tuple[int, int]:
    now = int(time.time())
    start = int(start if start is not None else now - 3600)
    end = int(end if end is not None else now + 6 * 3600)
    return start, min(max(end, start + 60), start + MAX_WINDOW)


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Register the card, the websocket commands and the REST view (once per start)."""
    await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(CARD_PATH), True)])
    add_extra_js_url(hass, f"{CARD_URL}?v={VERSION}")
    websocket_api.async_register_command(hass, ws_guide)
    websocket_api.async_register_command(hass, ws_synopsis)
    hass.http.register_view(FreeviewEpgView())

    # Older YAML setups (`freeview_epg:` in configuration.yaml) become a config entry.
    if DOMAIN in config and not hass.config_entries.async_entries(DOMAIN):
        hass.async_create_task(
            hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_IMPORT}, data={})
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: FreeviewConfigEntry) -> bool:
    coordinator = FreeviewCoordinator(hass, entry)
    await coordinator.async_load()
    entry.runtime_data = coordinator
    if coordinator.data:
        # Saved listings are good to go; refresh in the background rather than holding up startup.
        entry.async_create_background_task(hass, coordinator.async_refresh(), f"{DOMAIN}_first_refresh")
    else:
        await coordinator.async_config_entry_first_refresh()
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_reload))
    return True


async def _reload(hass: HomeAssistant, entry: FreeviewConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: FreeviewConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.async_shutdown()
    return unloaded


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """1.0.0 entries had no settings: give them a region, from Home Assistant's location if possible."""
    if entry.version == 1 and entry.minor_version < 2:
        from .config_flow import detect_region

        found = await detect_region(hass)
        nid, region = found if found else (DEFAULT_NID, "London")
        hass.config_entries.async_update_entry(
            entry, data={**entry.data, CONF_NID: nid, CONF_REGION: region}, minor_version=2
        )
        _LOGGER.info("Freeview EPG region set to %s (%s)", region, nid)
    return True


@websocket_api.websocket_command(
    {
        vol.Required("type"): "freeview_epg/guide",
        vol.Optional("nid"): vol.Coerce(int),
        vol.Optional("start"): vol.Coerce(int),
        vol.Optional("end"): vol.Coerce(int),
        vol.Optional("channels"): [str],
    }
)
@websocket_api.async_response
async def ws_guide(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    coordinator = _coordinator(hass)
    if coordinator is None:
        connection.send_error(msg["id"], "not_set_up", "Freeview EPG isn't set up")
        return
    start, end = _clamp(msg.get("start"), msg.get("end"))
    connection.send_result(msg["id"], await coordinator.guide_for(msg.get("nid"), msg.get("channels"), start, end))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "freeview_epg/synopsis",
        vol.Optional("nid"): vol.Coerce(int),
        vol.Required("channel"): str,
        vol.Required("start"): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_synopsis(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    coordinator = _coordinator(hass)
    if coordinator is None:
        connection.send_error(msg["id"], "not_set_up", "Freeview EPG isn't set up")
        return
    text = await coordinator.synopsis(msg.get("nid"), msg["channel"], msg["start"])
    connection.send_result(msg["id"], {"synopsis": text})


class FreeviewEpgView(HomeAssistantView):
    """GET /api/freeview_epg?nid=..&start=..&end=..&channel=..&channel=.. (kept for 1.0.0 cards)."""

    url = "/api/freeview_epg"
    name = "api:freeview_epg"
    requires_auth = True

    async def get(self, request: web.Request) -> web.Response:
        hass: HomeAssistant = request.app["hass"]
        coordinator = _coordinator(hass)
        if coordinator is None:
            return self.json_message("Freeview EPG isn't set up", 404)
        try:
            nid = int(request.query["nid"]) if request.query.get("nid") else None
            start, end = _clamp(
                int(request.query["start"]) if "start" in request.query else None,
                int(request.query["end"]) if "end" in request.query else None,
            )
        except ValueError:
            return self.json_message("nid, start and end must be integers", 400)
        channels = request.query.getall("channel", []) or None
        return self.json(await coordinator.guide_for(nid, channels, start, end))
