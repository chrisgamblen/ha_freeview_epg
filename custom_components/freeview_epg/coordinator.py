"""Keeps the region's guide up to date in the background, and on disk."""
from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from datetime import timedelta
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_utc_time_change
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import FreeviewApi, FreeviewError, Guide, merge, parse_day, window
from .const import (
    ADHOC_TTL,
    CONF_NID,
    DAY,
    DOMAIN,
    FAILING_AFTER,
    KEEP_PAST,
    SYNOPSIS_CACHE,
    UPDATE_HOURS,
)

_LOGGER = logging.getLogger(__name__)
STORE_VERSION = 1


class FreeviewCoordinator(DataUpdateCoordinator[Guide]):
    """Fetches today's and tomorrow's day files every few hours and just after midnight UTC.

    Cards read from memory, so opening the guide never waits on Freeview. The trimmed guide
    is saved to .storage, so a restart or a Freeview outage still leaves days of listings.
    """

    config_entry: ConfigEntry

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=timedelta(hours=UPDATE_HOURS),
            always_update=False,
        )
        self.api = FreeviewApi(async_get_clientsession(hass))
        self.nid: int = int(entry.data[CONF_NID])
        self.last_success: float | None = None
        self.last_error: str | None = None
        self._store: Store = Store(hass, STORE_VERSION, f"{DOMAIN}.{entry.entry_id}")
        self._adhoc: dict[int, tuple[float, Guide]] = {}
        self._adhoc_locks: dict[int, asyncio.Lock] = {}
        self._synopsis: OrderedDict[str, str] = OrderedDict()
        self._synopsis_pending: dict[str, asyncio.Task] = {}
        self._warm_task: asyncio.Task | None = None
        self._unsub_midnight = None

    async def async_load(self) -> None:
        """Start from what was saved last time, so cards have data before the first fetch."""
        stored = await self._store.async_load()
        if stored and stored.get("nid") == self.nid:
            self.data = stored.get("guide") or {}
            self.last_success = stored.get("last_success")
        self._unsub_midnight = async_track_utc_time_change(
            self.hass, self._midnight, hour=0, minute=7, second=0
        )

    @callback
    def _midnight(self, _now) -> None:
        self.hass.async_create_task(self.async_request_refresh())

    async def async_shutdown(self) -> None:
        if self._unsub_midnight:
            self._unsub_midnight()
        if self._warm_task:
            self._warm_task.cancel()
        await super().async_shutdown()

    async def _fetch_days(self, nid: int, days: list[int]) -> list[Guide]:
        guides = []
        for day in days:  # one at a time: each file is about 2 MB
            text = await self.api.day(nid, day)
            guides.append(await self.hass.async_add_executor_job(parse_day, text))
        return guides

    async def _async_update_data(self) -> Guide:
        now = int(time.time())
        today = now // DAY * DAY
        days = [today, today + DAY]
        if not self.data:
            days.insert(0, today - DAY)  # programmes that began before midnight
        try:
            fresh = await self._fetch_days(self.nid, days)
        except FreeviewError as err:
            self._failed(str(err))
            raise UpdateFailed(str(err)) from err
        if not any(fresh):
            self._failed("Freeview returned an empty guide")
            raise UpdateFailed("Freeview returned an empty guide")

        guide = merge(self.data or {}, *fresh, keep_from=now - KEEP_PAST)
        self.last_success = now
        self.last_error = None
        ir.async_delete_issue(self.hass, DOMAIN, "fetch_failing")
        self._store.async_delay_save(
            lambda: {"nid": self.nid, "last_success": self.last_success, "guide": guide}, 5
        )
        return guide

    def _failed(self, error: str) -> None:
        self.last_error = error
        _LOGGER.warning("Freeview guide update failed: %s", error)
        if self.last_success is None or time.time() - self.last_success > FAILING_AFTER:
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                "fetch_failing",
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="fetch_failing",
                translation_placeholders={"error": error},
            )

    # ---------- what cards ask for ----------

    async def guide_for(self, nid: int | None, channels: list[str] | None, start: int, end: int) -> dict[str, Any]:
        nid = int(nid or self.nid)
        guide = (self.data or {}) if nid == self.nid else await self._adhoc_guide(nid, start, end)
        result = window(guide, channels, start, end)
        self._warm(nid, guide, channels)
        return {"nid": nid, "start": start, "end": end, "channels": result}

    async def _adhoc_guide(self, nid: int, start: int, end: int) -> Guide:
        """A card that names another region gets it fetched on demand and cached for 30 minutes."""
        async with self._adhoc_locks.setdefault(nid, asyncio.Lock()):
            cached = self._adhoc.get(nid)
            if cached and cached[0] > time.time():
                return cached[1]
            first = start // DAY * DAY - DAY
            try:
                fresh = await self._fetch_days(nid, list(range(first, end + 1, DAY)))
            except FreeviewError as err:
                _LOGGER.warning("Freeview guide for region %s failed: %s", nid, err)
                return cached[1] if cached else {}
            guide = merge(*fresh, keep_from=int(time.time()) - KEEP_PAST)
            self._adhoc[nid] = (time.time() + ADHOC_TTL, guide)
            return guide

    def _find(self, guide: Guide, channel: str, start: int) -> tuple[dict, list] | None:
        chan = guide.get(channel.casefold())
        if not chan:
            return None
        for ev in chan["events"]:
            if ev[0] == start:
                return chan, ev
        return None

    async def synopsis(self, nid: int | None, channel: str, start: int) -> str:
        nid = int(nid or self.nid)
        guide = (self.data or {}) if nid == self.nid else self._adhoc.get(nid, (0, {}))[1]
        found = self._find(guide, channel, start)
        if not found:
            return ""
        chan, ev = found
        return await self._synopsis_for(nid, chan, ev)

    async def _synopsis_for(self, nid: int, chan: dict, ev: list) -> str:
        pid = ev[4]
        if not pid:
            return ""
        key = f"{nid}|{pid}"
        if key in self._synopsis:
            self._synopsis.move_to_end(key)
            return self._synopsis[key]
        task = self._synopsis_pending.get(key)
        if task is None:
            task = self.hass.async_create_task(
                self.api.synopsis(nid, chan.get("service_id") or "", pid, ev[0], ev[1])
            )
            self._synopsis_pending[key] = task
        try:
            text = await task
        except FreeviewError as err:
            _LOGGER.debug("No description for %s: %s", pid, err)
            return ""
        finally:
            self._synopsis_pending.pop(key, None)
        self._synopsis[key] = text
        while len(self._synopsis) > SYNOPSIS_CACHE:
            self._synopsis.popitem(last=False)
        return text

    def _warm(self, nid: int, guide: Guide, channels: list[str] | None) -> None:
        """Fetch descriptions for now and next on the card's channels in the background."""
        if not channels or (self._warm_task and not self._warm_task.done()):
            return
        now = time.time()
        todo = []
        for name in channels:
            chan = guide.get(name.casefold())
            if not chan:
                continue
            upcoming = [ev for ev in chan["events"] if ev[1] > now][:2]
            todo += [(chan, ev) for ev in upcoming if ev[4] and f"{nid}|{ev[4]}" not in self._synopsis]
        if not todo:
            return

        async def run() -> None:
            for chan, ev in todo:  # one at a time, to stay polite
                await self._synopsis_for(nid, chan, ev)

        self._warm_task = self.config_entry.async_create_background_task(self.hass, run(), f"{DOMAIN}_warm")

    def stats(self) -> dict[str, Any]:
        guide = self.data or {}
        ends = [chan["events"][-1][1] for chan in guide.values() if chan["events"]]
        return {
            "channels": len(guide),
            "programmes": sum(len(chan["events"]) for chan in guide.values()),
            "listings_until": max(ends) if ends else None,
        }
