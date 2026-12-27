"""Constants for Freeview EPG."""
from __future__ import annotations

DOMAIN = "freeview_epg"
VERSION = "1.1.5"

CONF_NID = "nid"
CONF_REGION = "region"

DEFAULT_NID = 64257  # London, Freeview's own default
API_BASE = "https://www.freeview.co.uk/api"
SYNOPSIS_CACHE = 3000  # descriptions kept in memory

DAY = 86400
UPDATE_HOURS = 4  # plus a refresh just after midnight UTC, when Freeview starts a new day file
KEEP_PAST = 26 * 3600  # keep finished programmes this long, for programmes that began before midnight
FAILING_AFTER = DAY  # raise a repair notice after this long without a successful update
ADHOC_TTL = 30 * 60  # cache for regions other than the configured one
MAX_WINDOW = 2 * DAY

CARD_URL = f"/{DOMAIN}/freeview-epg-card.js"
