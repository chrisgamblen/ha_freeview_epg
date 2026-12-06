/*
 * Freeview EPG card for Home Assistant
 * A horizontally scrolling TV guide that opens at "now".
 * Data comes from the freeview_epg custom integration (GET /api/freeview_epg).
 *
 * type: custom:freeview-epg-card
 * entity: media_player.bravia_xr_77a95l   # optional: highlights current channel, tap to switch
 * nid: 64304                               # Freeview region (network id)
 * channels:                                # optional: omit to show every channel
 *   - name: BBC ONE EastHD                 # channel title exactly as Freeview lists it
 *     logo: /local/images/tv-channels/bbc-one.png
 *     media_content_id: BBC ONE EastHD     # optional, defaults to name
 */

const VERSION = "1.0.0";
const MIN = 60;

class FreeviewEpgCard extends HTMLElement {
  setConfig(config) {
    this._config = {
      nid: 64304,
      hours_before: 1,
      hours_after: 6,
      px_per_minute: 4,
      row_height: 56,
      channel_width: 96,
      height: null,
      refresh_minutes: 15,
      media_content_type: "channel",
      show_past: true,
      ...config,
    };
    this._channels = (config.channels || []).map((c) =>
      typeof c === "string" ? { name: c } : { ...c }
    );
    this._data = null;
    this._error = null;
    this._selected = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._renderShell();
    if (this._connected) {
      this._startTimers();
      this._observe();
    }
    if (this._hass) this._load();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first && this._config) this._load();
    const watching = this._watchingKey();
    if (watching !== this._lastWatching) {
      this._lastWatching = watching;
      this._markWatching();
    }
  }

  getCardSize() {
    return Math.ceil(((this._channels.length || 8) * this._config.row_height + 40) / 50);
  }

  static getStubConfig() {
    return { nid: 64304, channels: ["BBC ONE EastHD", "BBC TWO HD", "ITV1 HD", "Channel 4 HD", "5 HD"] };
  }

  connectedCallback() {
    this._connected = true;
    if (!this._config) return;
    this._startTimers();
    this._observe();
    if (this._hass && !this._data) this._load();
  }

  _startTimers() {
    clearInterval(this._tick);
    clearInterval(this._refresh);
    this._tick = setInterval(() => this._updateNow(), 30 * 1000);
    this._refresh = setInterval(() => this._load(), this._config.refresh_minutes * 60 * 1000);
  }

  _observe() {
    // Popups animate in, so wait until we actually have a width before scrolling to now.
    if (this._ro) this._ro.disconnect();
    if (!this._scrollEl || !window.ResizeObserver) return;
    this._ro = new ResizeObserver(() => {
      if (this._scrollEl.clientWidth > 0 && !this._scrolled && this._data) this._scrollToNow();
    });
    this._ro.observe(this._scrollEl);
  }

  disconnectedCallback() {
    this._connected = false;
    clearInterval(this._tick);
    clearInterval(this._refresh);
    if (this._ro) this._ro.disconnect();
    this._ro = null;
    this._scrolled = false;
  }

  /* ---------- data ---------- */

  _window() {
    const now = Date.now() / 1000;
    const halfHour = 30 * MIN;
    const start = Math.floor((now - this._config.hours_before * 3600) / halfHour) * halfHour;
    const end = Math.ceil((now + this._config.hours_after * 3600) / halfHour) * halfHour;
    return { start, end };
  }

  async _load() {
    if (!this._hass || this._loading) return;
    this._loading = true;
    const { start, end } = this._window();
    const params = new URLSearchParams({ nid: this._config.nid, start, end });
    this._channels.forEach((c) => params.append("channel", c.name));
    try {
      const data = await this._hass.callApi("GET", `freeview_epg?${params}`);
      const changedWindow = !this._data || this._data.start !== data.start;
      this._data = data;
      this._error = null;
      this._renderGrid(changedWindow);
    } catch (err) {
      this._error =
        err && err.status_code === 404
          ? "The freeview_epg integration isn't loaded. Add `freeview_epg:` to configuration.yaml and restart."
          : `Couldn't load the guide: ${(err && (err.body?.message || err.message)) || err}`;
      this._renderGrid(true);
    } finally {
      this._loading = false;
    }
  }

  _channelConfig(title) {
    const t = title.toLowerCase();
    return this._channels.find((c) => c.name.toLowerCase() === t) || { name: title };
  }

  _watchingKey() {
    const ent = this._config?.entity && this._hass?.states[this._config.entity];
    if (!ent || ent.state === "off") return null;
    return (ent.attributes.media_channel || "").toLowerCase() || null;
  }

  /* ---------- rendering ---------- */

  _renderShell() {
    const c = this._config;
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; --epg-px: ${c.px_per_minute}px; --epg-row: ${c.row_height}px; --epg-chan: ${c.channel_width}px; }
        ha-card { overflow: hidden; }
        .scroll {
          position: relative; overflow: auto; overscroll-behavior: contain;
          ${c.height ? `max-height: ${c.height};` : ""}
          scrollbar-width: thin;
        }
        .grid { position: relative; }
        .ruler, .row { display: flex; }
        .ruler {
          position: sticky; top: 0; z-index: 3; height: 28px;
          background: var(--card-background-color, var(--ha-card-background, #fff));
          border-bottom: 1px solid var(--divider-color);
        }
        .corner, .chan {
          position: sticky; left: 0; z-index: 2; flex: 0 0 var(--epg-chan); width: var(--epg-chan);
          background: var(--card-background-color, var(--ha-card-background, #fff));
          border-right: 1px solid var(--divider-color); box-sizing: border-box;
        }
        .corner { z-index: 4; display: flex; align-items: center; justify-content: center;
          font-size: 12px; font-weight: 600; color: var(--secondary-text-color); }
        .track { position: relative; flex: 0 0 auto; }
        .tick { position: absolute; top: 0; height: 100%; padding-left: 6px; box-sizing: border-box;
          border-left: 1px solid var(--divider-color); font-size: 12px; line-height: 28px;
          color: var(--secondary-text-color); white-space: nowrap; }
        .row { height: var(--epg-row); border-bottom: 1px solid var(--divider-color); }
        .row.watching .chan { box-shadow: inset 4px 0 0 var(--primary-color); }
        .chan { display: flex; align-items: center; justify-content: center; padding: 6px; cursor: pointer; }
        .chan img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .chan span { font-size: 12px; font-weight: 600; text-align: center; line-height: 1.2;
          color: var(--primary-text-color); overflow: hidden; }
        .prog {
          position: absolute; top: 3px; bottom: 3px; box-sizing: border-box; padding: 5px 8px;
          border-radius: 6px; overflow: hidden; cursor: pointer;
          background: var(--secondary-background-color, rgba(127,127,127,.12));
          border: 1px solid transparent; color: var(--primary-text-color);
        }
        .prog:hover { border-color: var(--primary-color); }
        .prog.past { opacity: .45; }
        .prog.live { background: rgba(var(--rgb-primary-color, 3,169,244), .16); }
        .prog.selected { border-color: var(--primary-color); }
        .prog .t { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .prog .s { font-size: 11px; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .prog .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--primary-color); }
        .now { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; z-index: 1;
          background: var(--error-color, #db4437); pointer-events: none; }
        .now::before { content: ""; position: absolute; top: 22px; left: -4px; width: 10px; height: 10px;
          border-radius: 50%; background: inherit; }
        .msg { padding: 16px; color: var(--secondary-text-color); }
        .note { font-size: 12px; color: var(--secondary-text-color); padding: 0 16px; }
        .note:not(:empty) { padding: 8px 16px; }
        .detail { display: none; gap: 12px; padding: 12px 16px; border-top: 1px solid var(--divider-color); align-items: center; }
        .detail.open { display: flex; }
        .detail img { width: 112px; aspect-ratio: 16/9; object-fit: cover; border-radius: 6px; flex: 0 0 auto; background: var(--secondary-background-color); }
        .detail .info { flex: 1 1 auto; min-width: 0; }
        .detail .dt { font-weight: 600; }
        .detail .ds, .detail .dm { font-size: 13px; color: var(--secondary-text-color); }
        .detail button {
          flex: 0 0 auto; border: 0; border-radius: 18px; padding: 8px 16px; cursor: pointer;
          background: var(--primary-color); color: var(--text-primary-color, #fff); font: inherit; font-weight: 600;
        }
      </style>
      <ha-card>
        <div class="scroll"><div class="msg">Loading guide\u2026</div></div>
        <div class="note"></div>
        <div class="detail"></div>
      </ha-card>`;
    this._noteEl = this.shadowRoot.querySelector(".note");
    this._scrollEl = this.shadowRoot.querySelector(".scroll");
    this._detailEl = this.shadowRoot.querySelector(".detail");
    this._scrollEl.addEventListener("click", (e) => this._onClick(e));
    this._detailEl.addEventListener("click", (e) => {
      if (e.target.closest("button")) this._watch(this._selected?.channel);
    });
  }

  _x(t) {
    return ((t - this._data.start) / MIN) * this._config.px_per_minute;
  }

  _fmt(t) {
    return new Date(t * 1000).toLocaleTimeString(this._hass?.locale?.language || "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  _renderGrid(rescroll) {
    if (!this._scrollEl) return;
    if (this._error) {
      this._scrollEl.innerHTML = `<div class="msg">${esc(this._error)}</div>`;
      return;
    }
    const d = this._data;
    const now = Date.now() / 1000;
    const width = this._x(d.end);
    const keepLeft = this._scrollEl.scrollLeft;
    const keepTop = this._scrollEl.scrollTop;

    let ticks = "";
    for (let t = d.start; t < d.end; t += 30 * MIN) {
      ticks += `<div class="tick" style="left:${this._x(t)}px;width:${30 * this._config.px_per_minute}px">${this._fmt(t)}</div>`;
    }

    const rows = d.channels
      .map((ch, ci) => {
        const cfg = this._channelConfig(ch.title);
        const label = cfg.logo
          ? `<img src="${esc(cfg.logo)}" alt="${esc(ch.title)}" title="${esc(ch.title)}">`
          : `<span>${esc(cfg.label || ch.title)}</span>`;
        const progs = ch.events
          .filter((ev) => this._config.show_past || ev.end > now)
          .map((ev, ei) => {
            const left = Math.max(0, this._x(ev.start));
            const right = Math.min(width, this._x(ev.end));
            const w = right - left;
            if (w <= 0) return "";
            const live = ev.start <= now && ev.end > now;
            const cls = live ? "live" : ev.end <= now ? "past" : "";
            const pct = live ? ((now - ev.start) / (ev.end - ev.start)) * 100 : 0;
            const sub = cleanSub(ev);
            return `<div class="prog ${cls}" data-c="${ci}" data-e="${ei}" style="left:${left}px;width:${w - 2}px"
                      title="${esc(this._fmt(ev.start))}\u2013${esc(this._fmt(ev.end))} ${esc(ev.title)}">
                      <div class="t">${esc(ev.title)}</div>
                      ${w > 70 ? `<div class="s">${esc(this._fmt(ev.start))}${sub ? " \u00b7 " + esc(sub) : ""}</div>` : ""}
                      ${live ? `<div class="bar" style="width:${pct}%"></div>` : ""}
                    </div>`;
          })
          .join("");
        return `<div class="row" data-title="${esc(ch.title.toLowerCase())}">
                  <div class="chan" data-c="${ci}" title="Watch ${esc(ch.title)}">${label}</div>
                  <div class="track" style="width:${width}px">${progs}</div>
                </div>`;
      })
      .join("");

    const missing = this._channels
      .filter((c) => !d.channels.some((ch) => ch.title.toLowerCase() === c.name.toLowerCase()))
      .map((c) => c.name);

    this._scrollEl.innerHTML = `
      <div class="grid" style="width:calc(var(--epg-chan) + ${width}px)">
        <div class="ruler"><div class="corner">${esc(this._dayLabel())}</div><div class="track" style="width:${width}px">${ticks}</div></div>
        ${rows || `<div class="msg">No programmes found for this region and channel list.</div>`}
        <div class="now"></div>
      </div>`;
    this._noteEl.innerHTML = missing.length
      ? `Not in the guide for region ${esc(this._config.nid)}: ${missing.map(esc).join(", ")}`
      : "";

    this._updateNow();
    this._markWatching();
    if (rescroll || !this._scrolled) {
      this._scrolled = false;
      this._scrollToNow();
    } else {
      this._scrollEl.scrollLeft = keepLeft;
      this._scrollEl.scrollTop = keepTop;
    }
  }

  _dayLabel() {
    return new Date().toLocaleDateString(this._hass?.locale?.language || "en-GB", { weekday: "short" });
  }

  _updateNow() {
    if (!this._data || !this._scrollEl) return;
    const now = Date.now() / 1000;
    if (now > this._data.end - 30 * MIN) return this._load(); // slide the window forward
    const line = this._scrollEl.querySelector(".now");
    if (line) line.style.left = `calc(var(--epg-chan) + ${this._x(now)}px)`;
    // Refresh live/past state cheaply by re-rendering when a programme boundary passes.
    const last = this._lastNow;
    this._lastNow = now;
    const boundary =
      last && this._data.channels.some((ch) => ch.events.some((ev) => ev.end > last && ev.end <= now));
    if (boundary) this._renderGrid(false);
    else
      this._scrollEl.querySelectorAll(".prog.live").forEach((el) => {
        const ev = this._data.channels[el.dataset.c]?.events[el.dataset.e];
        const bar = el.querySelector(".bar");
        if (ev && bar) bar.style.width = `${((now - ev.start) / (ev.end - ev.start)) * 100}%`;
      });
  }

  _scrollToNow() {
    if (!this._data || !this._scrollEl || this._scrollEl.clientWidth === 0) return;
    const now = Date.now() / 1000;
    // Put "now" a quarter of the way in, so the current programme's start is visible.
    const visible = this._scrollEl.clientWidth - this._config.channel_width;
    this._scrollEl.scrollLeft = Math.max(0, this._x(now) - visible * 0.25);
    this._scrolled = true;
  }

  _markWatching() {
    if (!this._scrollEl) return;
    const key = this._watchingKey();
    this._scrollEl.querySelectorAll(".row").forEach((row) => {
      const cfg = this._channelConfig(row.dataset.title);
      const ids = [row.dataset.title, (cfg.media_content_id || "").toLowerCase()];
      row.classList.toggle("watching", !!key && ids.includes(key));
    });
  }

  /* ---------- interaction ---------- */

  _onClick(e) {
    const chan = e.target.closest(".chan");
    if (chan) return this._watch(this._data.channels[chan.dataset.c]);
    const prog = e.target.closest(".prog");
    if (!prog) return;
    const ch = this._data.channels[prog.dataset.c];
    const ev = ch.events[prog.dataset.e];
    this._scrollEl.querySelectorAll(".prog.selected").forEach((el) => el.classList.remove("selected"));
    prog.classList.add("selected");
    this._selected = { channel: ch, event: ev };
    const now = Date.now() / 1000;
    const live = ev.start <= now && ev.end > now;
    const sub = cleanSub(ev);
    this._detailEl.innerHTML = `
      ${ev.image ? `<img src="${esc(ev.image)}" alt="" onerror="this.remove()">` : ""}
      <div class="info">
        <div class="dt">${esc(ev.title)}</div>
        ${sub ? `<div class="ds">${esc(sub)}</div>` : ""}
        <div class="dm">${esc(ch.title)} \u00b7 ${esc(this._fmt(ev.start))}\u2013${esc(this._fmt(ev.end))}${live ? " \u00b7 on now" : ""}</div>
      </div>
      ${this._config.entity ? `<button>${live ? "Watch now" : "Go to channel"}</button>` : ""}`;
    this._detailEl.classList.add("open");
  }

  _watch(ch) {
    if (!ch || !this._config.entity || !this._hass) return;
    const cfg = this._channelConfig(ch.title);
    const data = cfg.action_data || {
      entity_id: this._config.entity,
      media_content_id: cfg.media_content_id || ch.title,
      media_content_type: this._config.media_content_type,
    };
    const [domain, service] = (cfg.action || "media_player.play_media").split(".");
    this._hass.callService(domain, service, data);
    this.dispatchEvent(
      new CustomEvent("hass-notification", {
        detail: { message: `Switching to ${ch.title}` },
        bubbles: true,
        composed: true,
      })
    );
  }
}

// Freeview often puts the broadcast date in the subtitle ("Evening News: 05/12/2026"); drop it.
function cleanSub(ev) {
  const sub = String(ev.subtitle || "").replace(/(:\s*)?\d{2}\/\d{2}\/\d{4}$/, "").trim();
  return sub && sub !== ev.title ? sub : "";
}

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

if (!customElements.get("freeview-epg-card")) {
  customElements.define("freeview-epg-card", FreeviewEpgCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "freeview-epg-card",
    name: "Freeview EPG",
    description: "Scrollable Freeview TV guide that opens at the current time.",
  });
  console.info(`%c FREEVIEW-EPG-CARD %c v${VERSION} `, "background:#5a2d82;color:#fff", "background:#ddd;color:#000");
}
