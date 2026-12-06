"""Freeview EPG: a small authenticated proxy for the Freeview TV guide API.

The Freeview API does not send CORS headers, so the dashboard card cannot call
it directly. This exposes GET /api/freeview_epg, which fetches the day files
server-side (cached for 30 minutes), trims them to the requested channels and
time window, and returns compact JSON with epoch timestamps.

It also serves the custom:freeview-epg-card dashboard card and loads it on
every dashboard, so no Lovelace resource needs adding by hand.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import datetime
from pathlib import Path

from aiohttp import web

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.config_entries import SOURCE_IMPORT, ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession

_LOGGER = logging.getLogger(__name__)

DOMAIN = "freeview_epg"
API_URL = "https://www.freeview.co.uk/api/tv-guide"
CACHE_TTL = 30 * 60  # Freeview itself caches for 30 minutes
EMPTY_TTL = 5 * 60
DAY = 86400
MAX_WINDOW = 2 * DAY

VERSION = "1.0.0"
CARD_URL = f"/{DOMAIN}/freeview-epg-card.js"
CARD_PATH = Path(__file__).parent / "frontend" / "freeview-epg-card.js"

CONFIG_SCHEMA = cv.empty_config_schema(DOMAIN)

_DURATION_RE = re.compile(
    r"P(?:(?P<d>\d+)D)?(?:T(?:(?P<h>\d+)H)?(?:(?P<m>\d+)M)?(?:(?P<s>\d+)S)?)?$"
)


def parse_duration(value: str) -> int:
    """ISO 8601 duration ('PT1H50M') to seconds."""
    match = _DURATION_RE.match(value or "")
    if not match:
        return 0
    parts = {k: int(v) if v else 0 for k, v in match.groupdict().items()}
    return parts["d"] * DAY + parts["h"] * 3600 + parts["m"] * 60 + parts["s"]


def parse_start(value: str) -> int:
    """'2026-12-05T00:55:00+0000' to epoch seconds."""
    return int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%S%z").timestamp())


def slim_programmes(programs: list, channels: list[str] | None, start: int, end: int) -> list:
    """Filter the raw feed to the wanted channels and window."""
    by_title: dict[str, dict] = {}
    for prog in programs:
        title = prog.get("title", "")
        key = title.casefold()
        if channels is not None and key not in channels:
            continue
        chan = by_title.setdefault(
            key, {"title": title, "service_id": prog.get("service_id"), "events": {}}
        )
        for ev in prog.get("events", []):
            try:
                ev_start = parse_start(ev["start_time"])
            except (KeyError, ValueError):
                continue
            ev_end = ev_start + parse_duration(ev.get("duration", ""))
            if ev_end <= start or ev_start >= end:
                continue
            uid = ev.get("uuid") or f"{ev_start}-{ev.get('main_title')}"
            chan["events"][uid] = {
                "title": ev.get("main_title", ""),
                "subtitle": ev.get("secondary_title", ""),
                "start": ev_start,
                "end": ev_end,
                "image": ev.get("image_url") or ev.get("fallback_image_url"),
            }

    order = channels if channels is not None else list(by_title)
    result = []
    for key in order:
        chan = by_title.get(key)
        if chan is None:
            continue
        events = sorted(chan["events"].values(), key=lambda e: e["start"])
        result.append({"title": chan["title"], "service_id": chan["service_id"], "events": events})
    return result


class FreeviewEpgView(HomeAssistantView):
    """GET /api/freeview_epg?nid=64304&start=..&end=..&channel=BBC%20TWO%20HD&channel=..."""

    url = "/api/freeview_epg"
    name = "api:freeview_epg"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._cache: dict[tuple[int, int], tuple[float, list]] = {}
        self._locks: dict[tuple[int, int], asyncio.Lock] = {}

    async def _day(self, nid: int, day_start: int) -> list:
        key = (nid, day_start)
        async with self._locks.setdefault(key, asyncio.Lock()):
            cached = self._cache.get(key)
            if cached and cached[0] > time.time():
                return cached[1]
            session = async_get_clientsession(self.hass)
            programs: list = []
            try:
                async with asyncio.timeout(30):
                    resp = await session.get(
                        API_URL,
                        params={"nid": nid, "start": day_start},
                        headers={"Accept": "application/json"},
                    )
                    resp.raise_for_status()
                    text = await resp.text()
                if text.strip():
                    programs = json.loads(text).get("data", {}).get("programs", []) or []
            except Exception as err:  # noqa: BLE001
                _LOGGER.warning("Freeview guide fetch failed (nid=%s, start=%s): %s", nid, day_start, err)
                if cached:
                    return cached[1]
            ttl = CACHE_TTL if programs else EMPTY_TTL
            self._cache[key] = (time.time() + ttl, programs)
            # Drop day files older than two days.
            for old in [k for k in self._cache if k[1] < day_start - 2 * DAY]:
                self._cache.pop(old, None)
                self._locks.pop(old, None)
            return programs

    async def get(self, request: web.Request) -> web.Response:
        try:
            nid = int(request.query.get("nid", "64257"))
            now = int(time.time())
            start = int(request.query.get("start", now - 3600))
            end = int(request.query.get("end", now + 6 * 3600))
        except ValueError:
            return self.json_message("nid, start and end must be integers", 400)
        end = min(max(end, start + 60), start + MAX_WINDOW)
        wanted = request.query.getall("channel", [])
        channels = [c.casefold() for c in wanted] if wanted else None

        # The API only answers for midnight-UTC day starts. Include the day
        # before so programmes that began before midnight are still shown.
        first_day = (start // DAY) * DAY - DAY
        days = range(first_day, end + 1, DAY)
        day_files = await asyncio.gather(*(self._day(nid, d) for d in days))

        programs = [p for day in day_files for p in day]
        result = slim_programmes(programs, channels, start, end)
        return self.json({"nid": nid, "start": start, "end": end, "channels": result})


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Register the proxy view and the dashboard card (once per start)."""
    hass.http.register_view(FreeviewEpgView(hass))
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(CARD_PATH), True)]
    )
    add_extra_js_url(hass, f"{CARD_URL}?v={VERSION}")

    # Older YAML setups (`freeview_epg:` in configuration.yaml) become a config entry.
    if DOMAIN in config and not hass.config_entries.async_entries(DOMAIN):
        hass.async_create_task(
            hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_IMPORT}, data={})
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Nothing per-entry: everything is registered in async_setup."""
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    return True
