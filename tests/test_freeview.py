"""Tests against a small captured-style feed; Freeview itself is never called."""
import json
import time
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.freeview_epg import api
from custom_components.freeview_epg.const import DOMAIN

DAY0 = int(time.time()) // 86400 * 86400


def _iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime(t))


def _feed(day_start):
    events = []
    for i in range(0, 86400, 3600):
        events.append({"program_id": f"crid://x/{day_start + i}", "main_title": f"Show {i // 3600}",
                       "secondary_title": "Ep 1", "start_time": _iso(day_start + i), "duration": "PT1H"})
    return json.dumps({"status": "success", "data": {"programs": [
        {"service_id": "4164", "title": "BBC ONE EastHD", "events": events},
        {"service_id": "4287", "title": "BBC TWO HD", "events": events[:3]},
    ]}})


def test_parse_merge_window():
    g = api.parse_day(_feed(DAY0))
    assert len(g["bbc one easthd"]["events"]) == 24
    merged = api.merge(g, api.parse_day(_feed(DAY0 + 86400)), keep_from=DAY0)
    assert len(merged["bbc one easthd"]["events"]) == 48
    w = api.window(merged, ["BBC ONE EastHD"], DAY0 + 3600, DAY0 + 3 * 3600)
    assert [e["title"] for e in w[0]["events"]] == ["Show 1", "Show 2"]
    assert api.parse_day("") == {}
    assert api.iso_duration(7500) == "PT2H5M"
    assert api.clean_synopsis({"synopsis": {"medium": "A  tale. [AD,S]"}}) == "A tale."


async def test_setup_ws_and_sensor(hass: HomeAssistant, hass_ws_client: WebSocketGenerator):
    async def fake_get(self, path, params):
        if path == "tv-guide":
            return _feed(params["start"])
        if path == "program":
            return json.dumps({"status": "success", "data": {"programs": [{"synopsis": {"medium": "Drama. [S]"}}]}})
        return ""

    async def fake_day(self, nid, day_start):
        return _feed(day_start)

    entry = MockConfigEntry(domain=DOMAIN, data={"nid": 64305, "region": "East Anglia"}, version=1, minor_version=2)
    entry.add_to_hass(hass)
    with patch.object(api.FreeviewApi, "day", fake_day), patch.object(api.FreeviewApi, "_get", fake_get):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        client = await hass_ws_client(hass)
        now = int(time.time())
        await client.send_json({"id": 1, "type": "freeview_epg/guide", "start": now - 3600, "end": now + 3600})
        res = await client.receive_json()
        assert res["success"], res
        titles = [c["title"] for c in res["result"]["channels"]]
        assert "BBC ONE EastHD" in titles
        start = now // 3600 * 3600
        await client.send_json({"id": 2, "type": "freeview_epg/synopsis", "channel": "BBC ONE EastHD", "start": start})
        res = await client.receive_json()
        assert res["success"], res
        assert res["result"]["synopsis"] == "Drama."
        state = hass.states.get("sensor.freeview_epg")
        assert state is not None and state.state not in ("unavailable", "unknown")
        assert state.attributes["programmes"] > 0
        assert await hass.config_entries.async_unload(entry.entry_id)


async def test_migration(hass: HomeAssistant):
    entry = MockConfigEntry(domain=DOMAIN, data={}, version=1, minor_version=1)
    entry.add_to_hass(hass)

    async def fake_network(self, **q):
        return 64305, "East Anglia"

    async def fake_day(self, nid, day_start):
        return _feed(day_start)

    with patch.object(api.FreeviewApi, "network", fake_network), patch.object(api.FreeviewApi, "day", fake_day):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    assert entry.minor_version == 2 and entry.data["nid"] == 64305


async def test_config_flow(hass: HomeAssistant):
    async def fake_network(self, **q):
        return (64306, "Postcode region") if "postcode" in q else (64305, "East Anglia")

    with patch.object(api.FreeviewApi, "network", fake_network), patch(
        "custom_components.freeview_epg.async_setup_entry", return_value=True
    ):
        result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
        assert result["type"] == "form"
        assert result["description_placeholders"]["region"] == "East Anglia"
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {"nid": 64305})
        assert result["type"] == "create_entry"
        assert result["data"] == {"nid": 64305, "region": "East Anglia"}
        entry = hass.config_entries.async_entries(DOMAIN)[0]
        result = await hass.config_entries.options.async_init(entry.entry_id)
        result = await hass.config_entries.options.async_configure(result["flow_id"], {"nid": 64305, "postcode": "nr1 1aa"})
        assert result["type"] == "create_entry"
        assert entry.data == {"nid": 64306, "region": "Postcode region"}
