"""Freeview TV guide API: fetching, and turning the raw feed into a compact guide.

The guide is held as {channel key: {"title", "service_id", "events": [[start, end, title, subtitle, programme id], ...]}},
with epoch seconds and events sorted by start. Parsing runs in an executor, because a day file is about 2 MB.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import UTC, datetime
from typing import Any

from aiohttp import ClientSession

from .const import API_BASE, DAY

_LOGGER = logging.getLogger(__name__)

_DURATION_RE = re.compile(r"P(?:(?P<d>\d+)D)?(?:T(?:(?P<h>\d+)H)?(?:(?P<m>\d+)M)?(?:(?P<s>\d+)S)?)?$")

Guide = dict[str, dict[str, Any]]


class FreeviewError(Exception):
    """Freeview didn't answer, or answered with something unusable."""


def parse_duration(value: str) -> int:
    """ISO 8601 duration ('PT1H50M') to seconds."""
    match = _DURATION_RE.match(value or "")
    if not match:
        return 0
    p = {k: int(v) if v else 0 for k, v in match.groupdict().items()}
    return p["d"] * DAY + p["h"] * 3600 + p["m"] * 60 + p["s"]


def iso_duration(seconds: int) -> str:
    """Seconds to the form Freeview uses, such as PT2H5M."""
    h, m = divmod(max(0, seconds) // 60, 60)
    return "PT" + (f"{h}H" if h else "") + (f"{m}M" if m or not h else "")


def parse_start(value: str) -> int:
    """'2026-12-05T00:55:00+0000' to epoch seconds."""
    return int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%S%z").timestamp())


_TAGS_RE = re.compile(r"\s*\[[A-Z,\s]+\]\s*$")


def clean_synopsis(program: dict) -> str:
    """The medium synopsis, without Freeview's trailing access tags such as [AD,S]."""
    syn = program.get("synopsis") or {}
    text = syn.get("medium") or syn.get("long") or syn.get("short") or ""
    return _TAGS_RE.sub("", " ".join(text.split()))


def parse_day(text: str) -> Guide:
    """Raw day file to a compact guide. Runs in an executor."""
    if not text.strip():
        return {}
    programs = (json.loads(text).get("data") or {}).get("programs") or []
    guide: Guide = {}
    for prog in programs:
        title = prog.get("title") or ""
        if not title:
            continue
        chan = guide.setdefault(title.casefold(), {"title": title, "service_id": prog.get("service_id"), "events": []})
        for ev in prog.get("events") or []:
            try:
                start = parse_start(ev["start_time"])
            except (KeyError, ValueError):
                continue
            end = start + parse_duration(ev.get("duration", ""))
            if end <= start:
                continue
            chan["events"].append([start, end, ev.get("main_title") or "", ev.get("secondary_title") or "", ev.get("program_id") or ""])
    return guide


def merge(*guides: Guide, keep_from: int) -> Guide:
    """Merge guides, newest last. Later events replace earlier ones that start at the same time."""
    out: Guide = {}
    for guide in guides:
        for key, chan in guide.items():
            target = out.setdefault(key, {"title": chan["title"], "service_id": chan.get("service_id"), "events": {}})
            target["title"] = chan["title"]
            for ev in chan["events"]:
                if ev[1] > keep_from:
                    target["events"][ev[0]] = ev
    for chan in out.values():
        events = sorted(chan["events"].values(), key=lambda e: e[0])
        # A newer day file can shift a schedule: drop anything an earlier event now overlaps.
        tidy: list = []
        for ev in events:
            if tidy and ev[0] < tidy[-1][1] and ev[0] != tidy[-1][0]:
                if ev[1] <= tidy[-1][1]:
                    continue
            tidy.append(ev)
        chan["events"] = tidy
    return out


def window(guide: Guide, channels: list[str] | None, start: int, end: int) -> list[dict]:
    """The part of a guide a card asked for, in the card's channel order."""
    keys = [c.casefold() for c in channels] if channels else list(guide)
    result = []
    for key in keys:
        chan = guide.get(key)
        if not chan:
            continue
        events = [
            {"start": e[0], "end": e[1], "title": e[2], "subtitle": e[3]}
            for e in chan["events"]
            if e[1] > start and e[0] < end
        ]
        result.append({"title": chan["title"], "service_id": chan.get("service_id"), "events": events})
    return result


class FreeviewApi:
    """Thin client for the two Freeview endpoints this integration uses."""

    def __init__(self, session: ClientSession) -> None:
        self._session = session

    async def _get(self, path: str, params: dict) -> str:
        try:
            async with asyncio.timeout(45):
                async with self._session.get(
                    f"{API_BASE}/{path}", params=params, headers={"Accept": "application/json"}
                ) as resp:
                    resp.raise_for_status()
                    return await resp.text()
        except (TimeoutError, OSError) as err:
            raise FreeviewError(f"{path}: {err!r}") from err
        except Exception as err:  # aiohttp.ClientError and friends
            raise FreeviewError(f"{path}: {err!r}") from err

    async def day(self, nid: int, day_start: int) -> str:
        """Raw day file. Freeview only answers for midnight-UTC starts; others come back empty."""
        return await self._get("tv-guide", {"nid": nid, "start": day_start})

    async def synopsis(self, nid: int, service_id: str, pid: str, start: int, end: int) -> str:
        """Description of one programme, from Freeview's programme-details call."""
        text = await self._get(
            "program",
            {
                "sid": service_id,
                "nid": nid,
                "pid": pid,
                "start_time": datetime.fromtimestamp(start, tz=UTC).strftime("%Y-%m-%dT%H:%M:%S+0000"),
                "duration": iso_duration(end - start),
            },
        )
        try:
            programs = (json.loads(text or "{}").get("data") or {}).get("programs") or []
        except ValueError as err:
            raise FreeviewError(f"program: {err!r}") from err
        return clean_synopsis(programs[0]) if programs else ""

    async def network(self, **query: Any) -> tuple[int, str] | None:
        """Region for a postcode (postcode=) or a location (lat=, lon=)."""
        try:
            data = json.loads(await self._get("get-network-id", query) or "{}")
        except (FreeviewError, ValueError) as err:
            _LOGGER.debug("Region lookup failed: %s", err)
            return None
        found = data.get("data") or {}
        if data.get("status") != "success" or not found.get("network_id"):
            return None
        return int(found["network_id"]), str(found.get("network_name") or found["network_id"])
