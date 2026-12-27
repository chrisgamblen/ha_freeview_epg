/*
 * Freeview EPG card for Home Assistant
 * A horizontally scrolling TV guide that opens at "now".
 * Data comes from the freeview_epg integration (websocket freeview_epg/guide,
 * falling back to GET /api/freeview_epg on older versions).
 *
 * type: custom:freeview-epg-card
 * entity: media_player.bravia_xr_77a95l   # optional: marks what you're watching, tap to switch
 * nid: 64304                               # optional: Freeview region, defaults to the integration's
 * channels:                                # optional: omit to show every channel
 *   - name: BBC ONE EastHD                 # channel title exactly as Freeview lists it
 *     logo: /local/images/tv-channels/bbc-one.png   # white logos are tinted with the text colour
 *     media_content_id: BBC ONE EastHD     # optional, defaults to name
 *     tint: false                          # optional: show this logo as it is
 * close_on_watch: false                    # optional: keep the popup open after switching channel
 */

const VERSION = "1.2.0";
const MIN = 60;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

class FreeviewEpgCard extends HTMLElement {
  setConfig(config) {
    this._config = {
      hours_before: 1,
      hours_after: 6,
      px_per_minute: 4,
      row_height: 56,
      channel_width: 96,
      height: null,
      refresh_minutes: 15,
      media_content_type: "channel",
      ...config,
    };
    this._channels = (config.channels || []).map((c) => (typeof c === "string" ? { name: c } : { ...c }));
    this._data = null;
    this._origin = null;
    this._rows = new Map();
    this._selected = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._renderShell();
    if (this._connected) this._start();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first && this._config && this._connected) this._load();
    const key = this._watchingKey();
    if (key !== this._lastWatching) {
      this._lastWatching = key;
      this._markWatching();
    }
  }

  getCardSize() {
    return Math.ceil(((this._channels.length || 8) * this._config.row_height + 40) / 50);
  }

  static getStubConfig() {
    return { channels: ["BBC ONE HD", "BBC TWO HD", "ITV1 HD", "Channel 4 HD", "5 HD"] };
  }

  connectedCallback() {
    this._connected = true;
    if (this._config) this._start();
  }

  disconnectedCallback() {
    this._connected = false;
    clearInterval(this._tick);
    clearInterval(this._refresh);
    clearTimeout(this._loadingTimer);
    if (this._ro) this._ro.disconnect();
    this._ro = null;
    this._scrolled = false;
  }

  _start() {
    clearInterval(this._tick);
    clearInterval(this._refresh);
    this._tick = setInterval(() => this._updateNow(), 30 * 1000);
    this._refresh = setInterval(() => this._load(), this._config.refresh_minutes * 60 * 1000);
    if (this._ro) this._ro.disconnect();
    // A popup scales in as it opens, so wait for a real width before scrolling to now.
    this._ro = new ResizeObserver(() => {
      if (!this._scrolled && this._data && this._scrollEl.clientWidth > 0) this._scrollToNow();
    });
    this._ro.observe(this._scrollEl);
    if (this._hass && !this._data) this._load();
  }

  /* ---------- data ---------- */

  _window() {
    const now = Date.now() / 1000;
    const half = 30 * MIN;
    // Positions are measured from a fixed origin, so later loads never move tiles that are already drawn.
    if (!this._origin) this._origin = Math.floor((now - this._config.hours_before * 3600) / half) * half;
    const end = Math.ceil((now + this._config.hours_after * 3600) / half) * half;
    return { start: this._origin, end };
  }

  async _fetch(start, end) {
    const channels = this._channels.map((c) => c.name);
    const msg = { type: "freeview_epg/guide", start, end };
    if (this._config.nid) msg.nid = Number(this._config.nid);
    if (channels.length) msg.channels = channels;
    try {
      return await this._hass.callWS(msg);
    } catch (err) {
      if (err?.code !== "unknown_command") throw err;
      const p = new URLSearchParams({ start, end });
      if (msg.nid) p.set("nid", msg.nid);
      channels.forEach((c) => p.append("channel", c));
      return this._hass.callApi("GET", `freeview_epg?${p}`);
    }
  }

  async _load() {
    if (!this._hass || this._loading) return;
    this._loading = true;
    const { start, end } = this._window();
    clearTimeout(this._loadingTimer);
    if (!this._data) this._loadingTimer = setTimeout(() => this._setNote("Loading\u2026"), 500);
    try {
      const data = await this._fetch(start, end);
      this._data = { ...data, start };
      this._error = null;
      this._patch();
    } catch (err) {
      this._error =
        err?.status_code === 404 || err?.code === "unknown_command" || err?.code === "not_set_up"
          ? "The Freeview EPG integration isn't set up. Add it under Settings \u203a Devices & services."
          : `Couldn't load the guide: ${err?.message || err?.body?.message || err}`;
      this._setNote(this._error);
    } finally {
      clearTimeout(this._loadingTimer);
      this._loading = false;
    }
  }

  _channelConfig(title) {
    const t = String(title).toLowerCase();
    return this._channels.find((c) => c.name.toLowerCase() === t) || { name: title };
  }

  _watchingKey() {
    const ent = this._config?.entity && this._hass?.states[this._config.entity];
    if (!ent || ent.state === "off" || ent.state === "unavailable") return null;
    return String(ent.attributes.media_channel || "").toLowerCase() || null;
  }

  /* ---------- layout ---------- */

  _renderShell() {
    const c = this._config;
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; --epg-px: ${c.px_per_minute}px; --epg-row: ${c.row_height}px; --epg-chan: ${c.channel_width}px;
          --epg-btn: color-mix(in srgb, var(--primary-text-color) 5%, transparent);
          --epg-on: color-mix(in srgb, var(--primary-color) 12%, transparent);
          --epg-on-line: color-mix(in srgb, var(--primary-color) 55%, transparent); }
        /* height caps the whole card. The grid gives up room to the description, so it stays in view. */
        ha-card { overflow: hidden; transition: none; display: flex; flex-direction: column;
          ${c.height ? `max-height: ${c.height};` : ""} }
        .scroll { position: relative; flex: 0 1 auto; min-height: calc(var(--epg-row) * 2 + 28px); overflow: auto;
          overscroll-behavior-x: contain; scrollbar-width: thin; scrollbar-color: var(--divider-color) transparent; }
        .note, .detail { flex: none; }
        .grid { position: relative; min-width: 100%; }
        .ruler, .row { display: flex; }
        .ruler { position: sticky; top: 0; z-index: 3; height: 28px;
          background: var(--ha-card-background, var(--card-background-color));
          border-bottom: 1px solid var(--divider-color); }
        .corner, .chan { position: sticky; left: 0; z-index: 2; flex: 0 0 var(--epg-chan); width: var(--epg-chan);
          box-sizing: border-box; background: var(--ha-card-background, var(--card-background-color));
          border-right: 1px solid var(--divider-color); }
        .corner { z-index: 4; display: flex; align-items: center; padding-left: 14px;
          font-size: var(--card-secondary-font-size, 12px); color: var(--secondary-text-color); }
        .track { position: relative; flex: 0 0 auto; }
        .tick { position: absolute; top: 0; height: 100%; padding-left: 6px; box-sizing: border-box;
          border-left: 1px solid var(--divider-color); line-height: 28px; white-space: nowrap;
          font-size: var(--card-secondary-font-size, 12px); color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
        .row { height: var(--epg-row); border-bottom: 1px solid var(--divider-color); }
        .row:last-of-type { border-bottom: 0; }
        .chan { display: flex; align-items: center; justify-content: center; padding: 8px 10px; cursor: pointer; }
        .chan::before { content: ""; position: absolute; inset: 0; background: transparent; pointer-events: none; }
        .row.watching .chan::before { background: var(--epg-on); }
        .chan img { position: relative; max-width: 100%; max-height: 100%; object-fit: contain; }
        .chan .logo { position: relative; display: block; width: 100%; height: 100%; background: var(--primary-text-color);
          -webkit-mask: var(--ico) center / contain no-repeat; mask: var(--ico) center / contain no-repeat; }
        .chan span { position: relative; font-size: var(--card-secondary-font-size, 12px); font-weight: 500; text-align: center;
          line-height: 1.2; color: var(--primary-text-color); overflow: hidden; }
        /* Three steps through time, by fill alone: past sinks into the card, upcoming is a faint lift,
           on now lifts further and has its progress bar. Only what the TV is playing and what you've
           tapped get an outline, in the primary colour. */
        .prog { position: absolute; top: 4px; bottom: 4px; box-sizing: border-box; padding: 6px 10px;
          border-radius: 10px; overflow: clip; cursor: pointer;
          background: color-mix(in srgb, var(--primary-text-color) 4%, transparent);
          border: 1px solid transparent; color: var(--primary-text-color); }
        .prog.past { background: color-mix(in srgb, #000 22%, transparent); }
        .prog.past .t, .prog.past .s { color: var(--secondary-text-color); }
        .prog.live { background: color-mix(in srgb, var(--primary-text-color) 11%, transparent); }
        .prog.playing, .prog.selected { background: var(--epg-on); border-color: var(--epg-on-line); }
        /* The label sticks just right of the channel column, so a programme that began off screen still shows its name. */
        .lbl { position: sticky; left: calc(var(--epg-chan) + 10px); display: inline-block; max-width: 100%; vertical-align: top; }
        .prog .t { font-size: var(--card-primary-font-size, 14px); font-weight: 500; line-height: 20px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .prog .s { font-size: var(--card-secondary-font-size, 12px); line-height: 16px; color: var(--secondary-text-color);
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
        .prog.narrow { padding: 6px; }
        .prog.narrow .s { display: none; }
        /* Padding would push a very short programme wider than its slot, over the next one. */
        .prog.tiny { padding: 0; }
        .prog.tiny .lbl { display: none; }
        .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--primary-color);
          transform-origin: left; transform: scaleX(0); }
        .prog:not(.live) .bar { display: none; }
        .now { position: absolute; top: 0; bottom: 0; left: 0; width: 2px; margin-left: -1px; z-index: 1;
          background: var(--primary-color); pointer-events: none; will-change: transform; }
        .note { padding: 12px 14px; font-size: var(--card-secondary-font-size, 12px); color: var(--secondary-text-color); }
        .note:empty { display: none; }
        .detail { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 0.2s ${EASE}; }
        .detail.open { grid-template-rows: 1fr; }
        .detail > div { overflow: hidden; }
        .dwrap { overflow: hidden; transition: height 0.2s ${EASE}; }
        .dbody { padding: 12px 14px; border-top: 1px solid var(--divider-color); }
        .dhead { display: flex; gap: 12px; align-items: center; }
        .syn { margin-top: 8px; font-size: var(--card-secondary-font-size, 12px); line-height: 17px;
          color: var(--secondary-text-color); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical;
          overflow: hidden; transition: opacity 0.2s ${EASE}; }
        .syn:empty { display: none; }
        .info { flex: 1 1 auto; min-width: 0; }
        .dt { font-size: var(--card-primary-font-size, 14px); font-weight: 500; color: var(--primary-text-color);
          white-space: nowrap; overflow: hidden;
          mask-image: linear-gradient(90deg, #000 calc(100% - 16px), transparent); -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 16px), transparent); }
        .dt span { display: inline-block; }
        .dt.drift span { animation: drift var(--drift-s, 8s) ease-in-out infinite alternate; }
        @keyframes drift { 0%, 15% { transform: translateX(0); } 85%, 100% { transform: translateX(var(--drift, 0px)); } }
        .ds, .dm { font-size: var(--card-secondary-font-size, 12px); color: var(--secondary-text-color);
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
        .btn { position: relative; flex: 0 0 auto; height: 34px; padding: 0 14px; border-radius: 10px; cursor: pointer;
          background: var(--epg-btn); border: 1px solid var(--divider-color); color: var(--primary-text-color);
          font: inherit; font-size: var(--card-secondary-font-size, 12px); font-weight: 500;
          display: inline-flex; align-items: center; gap: 6px; }
        .btn::after { content: ""; position: absolute; inset: -5px -2px; }
        .btn ha-icon { --mdc-icon-size: 15px; }
        /* Green marks the button that starts something (here: switching the TV), as on the Roborock popup.
           The words stay in the text colour. */
        .btn.go { --epg-go: var(--success-color, #34d399);
          border-color: color-mix(in srgb, var(--epg-go) 55%, transparent);
          background: color-mix(in srgb, var(--epg-go) 12%, transparent); }
        .ok { animation: ok 0.48s ease-out; }
        .err { animation: err 1.6s ease-out; }
        @keyframes ok { 0% { background: var(--epg-btn); } 17% { background: var(--epg-on); border-color: var(--epg-on-line); } 100% { background: var(--epg-btn); } }
        @keyframes err { 0%, 70% { background: color-mix(in srgb, var(--error-color) 14%, transparent); border-color: color-mix(in srgb, var(--error-color) 55%, transparent); } }
        .chan.ok, .chan.err { animation-name: none; }
        .chan.ok::before { animation: okcell 0.48s ease-out; }
        .chan.err::before { animation: errcell 1.6s ease-out; }
        @keyframes okcell { 17% { background: var(--epg-on); } }
        @keyframes errcell { 0%, 70% { background: color-mix(in srgb, var(--error-color) 14%, transparent); } }
        @media (prefers-reduced-motion: reduce) {
          .detail, .dwrap, .syn { transition: none; }
          .dt.drift span { animation: none; }
        }
      </style>
      <ha-card>
        <div class="scroll"></div>
        <div class="note"></div>
        <div class="detail"><div class="dwrap"><div class="dbody"></div></div></div>
      </ha-card>`;
    this._scrollEl = this.shadowRoot.querySelector(".scroll");
    this._noteEl = this.shadowRoot.querySelector(".note");
    this._detailEl = this.shadowRoot.querySelector(".detail");
    this._dbodyEl = this.shadowRoot.querySelector(".dbody");
    this._scrollEl.addEventListener("click", (e) => this._onClick(e));
    this._dbodyEl.addEventListener("click", (e) => {
      const b = e.target.closest(".btn");
      if (b && this._selected) this._watch(this._selected.channel, b);
    });
    this._rows = new Map();
    this._skeleton();
  }

  _x(t) {
    return ((t - this._origin) / MIN) * this._config.px_per_minute;
  }

  _fmt(t) {
    return new Date(t * 1000).toLocaleTimeString(this._hass?.locale?.language || "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  // The empty layout at full size, so nothing jumps when the data arrives.
  _skeleton() {
    const names = this._channels.length ? this._channels.map((c) => c.name) : [];
    const { start, end } = this._window();
    this._buildGrid(names, start, end);
  }

  _buildGrid(titles, start, end) {
    this._width = this._x(end);
    this._scrollEl.innerHTML = `
      <div class="grid" style="width:calc(var(--epg-chan) + ${this._width}px)">
        <div class="ruler"><div class="corner">${esc(this._dayLabel())}</div><div class="track"></div></div>
        <div class="rows"></div>
        <div class="now"></div>
      </div>`;
    this._gridEl = this._scrollEl.querySelector(".grid");
    this._rulerEl = this._scrollEl.querySelector(".ruler .track");
    this._rowsEl = this._scrollEl.querySelector(".rows");
    this._nowEl = this._scrollEl.querySelector(".now");
    this._rows = new Map();
    this._ticksEnd = start;
    this._extend(end);
    titles.forEach((t) => this._row(t));
    this._updateNow();
  }

  // Grow the timeline to the right without touching what's already drawn.
  _extend(end) {
    this._width = Math.max(this._width, this._x(end));
    this._gridEl.style.width = `calc(var(--epg-chan) + ${this._width}px)`;
    this._rulerEl.style.width = `${this._width}px`;
    let html = "";
    for (let t = this._ticksEnd; t < end; t += 30 * MIN) {
      html += `<div class="tick" style="left:${this._x(t)}px;width:${30 * this._config.px_per_minute}px">${this._fmt(t)}</div>`;
    }
    this._rulerEl.insertAdjacentHTML("beforeend", html);
    this._ticksEnd = Math.max(this._ticksEnd, end);
    this._rows.forEach((r) => (r.track.style.width = `${this._width}px`));
  }

  _row(title) {
    const key = title.toLowerCase();
    let r = this._rows.get(key);
    if (r) return r;
    const cfg = this._channelConfig(title);
    const el = document.createElement("div");
    el.className = "row";
    el.dataset.key = key;
    el.innerHTML = `<div class="chan" title="Watch ${esc(title)}">${this._logo(cfg, title)}</div><div class="track" style="width:${this._width}px"></div>`;
    this._rowsEl.appendChild(el);
    r = { el, track: el.querySelector(".track"), sig: "", events: [], title };
    this._rows.set(key, r);
    return r;
  }

  /* White logos on a transparent background are tinted with the text colour, like the media card's
     app icons, so they follow the theme. Colour logos are shown as they are. */
  _logo(cfg, title) {
    if (!cfg.logo) return `<span>${esc(cfg.label || title)}</span>`;
    const info = cfg.tint === false ? { mono: false } : logoInfo(cfg.logo, () => this._relogo());
    return info.mono
      ? `<span class="logo" role="img" aria-label="${esc(title)}" style="--ico:url('${esc(cfg.logo)}')"></span>`
      : `<img src="${esc(cfg.logo)}" alt="${esc(title)}">`;
  }

  _relogo() {
    this._rows.forEach((r) => {
      const chan = r.el.querySelector(".chan");
      const html = this._logo(this._channelConfig(r.title), r.title);
      if (chan && chan.innerHTML !== html) chan.innerHTML = html;
    });
  }

  // Update only the rows whose programmes changed.
  _patch() {
    const d = this._data;
    this._extend(d.end);
    this._setNote("");
    const seen = new Set();
    d.channels.forEach((ch) => {
      const r = this._row(ch.title);
      r.title = ch.title;
      seen.add(ch.title.toLowerCase());
      const events = ch.events.filter((ev) => ev.end > this._origin);
      const sig = events.map((ev) => `${ev.start}|${ev.end}|${ev.title}`).join(";");
      if (sig === r.sig) return;
      r.sig = sig;
      r.events = events;
      r.track.innerHTML = events
        .map((ev, i) => {
          const left = Math.max(0, this._x(ev.start));
          const w = this._x(ev.end) - left;
          if (w <= 0) return "";
          const sub = cleanSub(ev);
          return `<div class="prog${w < 30 ? " tiny" : w < 90 ? " narrow" : ""}" data-i="${i}" style="left:${left}px;width:${Math.max(1, w - 3)}px">
              <div class="lbl"><div class="t">${esc(ev.title)}</div>
              <div class="s">${esc(this._fmt(ev.start))}${sub ? " \u00b7 " + esc(sub) : ""}</div></div>
              <div class="bar"></div></div>`;
        })
        .join("");
    });
    const missing = this._channels.filter((c) => !seen.has(c.name.toLowerCase())).map((c) => c.name);
    missing.forEach((m) => this._rows.get(m.toLowerCase())?.el.remove());
    if (missing.length) this._setNote(`Not in the guide for this region: ${missing.map(esc).join(", ")}`);
    this._lastNow = 0;
    this._updateNow();
    this._markWatching();
    if (!this._scrolled) this._scrollToNow();
  }

  _setNote(text) {
    this._noteEl.innerHTML = text;
  }

  _dayLabel() {
    return new Date().toLocaleDateString(this._hass?.locale?.language || "en-GB", { weekday: "short" });
  }

  // Runs every 30 seconds: moves the now line and progress bars with transforms, and flips classes.
  _updateNow() {
    if (!this._nowEl) return;
    const now = Date.now() / 1000;
    this._nowEl.style.transform = `translateX(calc(var(--epg-chan) + ${this._x(now)}px))`;
    if (this._data && now > this._data.end - 30 * MIN) this._load();
    const watching = this._watchingKey();
    this._rows.forEach((r, key) => {
      r.track.querySelectorAll(".prog").forEach((el) => {
        const ev = r.events[el.dataset.i];
        if (!ev) return;
        const live = ev.start <= now && ev.end > now;
        el.classList.toggle("live", live);
        el.classList.toggle("past", ev.end <= now);
        el.classList.toggle("playing", live && this._isWatching(key, watching));
        if (live) {
          // Fill up to the now line. Measured on the tile as drawn, which is cut off at the guide's
          // left edge for programmes that began earlier, so the bar meets the line on every row.
          const left = Math.max(0, this._x(ev.start));
          const width = Math.max(1, this._x(ev.end) - left - 3);
          const f = Math.min(1, Math.max(0, (this._x(now) - left) / width));
          el.querySelector(".bar").style.transform = `scaleX(${f})`;
        }
      });
    });
  }

  _isWatching(key, watching) {
    if (!watching) return false;
    const cfg = this._channelConfig(key);
    return watching === key || watching === String(cfg.media_content_id || "").toLowerCase();
  }

  _markWatching() {
    const watching = this._watchingKey();
    this._rows.forEach((r, key) => r.el.classList.toggle("watching", this._isWatching(key, watching)));
    this._updateNowClassesOnly();
  }

  _updateNowClassesOnly() {
    const now = Date.now() / 1000;
    const watching = this._watchingKey();
    this._rows.forEach((r, key) =>
      r.track.querySelectorAll(".prog.live").forEach((el) =>
        el.classList.toggle("playing", this._isWatching(key, watching))
      )
    );
  }

  _scrollToNow() {
    if (!this._scrollEl || this._scrollEl.clientWidth === 0) return;
    const now = Date.now() / 1000;
    const visible = this._scrollEl.clientWidth - this._config.channel_width;
    this._scrollEl.scrollLeft = Math.max(0, this._x(now) - visible * 0.25);
    this._scrolled = true;
  }

  /* ---------- interaction ---------- */

  _onClick(e) {
    const chan = e.target.closest(".chan");
    const row = e.target.closest(".row");
    if (!row) return;
    const r = this._rows.get(row.dataset.key);
    if (chan) return this._watch(r, chan);
    const prog = e.target.closest(".prog");
    if (!prog) return;
    const ev = r.events[prog.dataset.i];
    this._scrollEl.querySelectorAll(".prog.selected").forEach((el) => el.classList.remove("selected"));
    if (this._selected?.event === ev) {
      this._selected = null;
      this._detailEl.classList.remove("open");
      return;
    }
    prog.classList.add("selected");
    this._selected = { channel: r, event: ev };
    this._showDetail(r, ev);
    this._keepInView(prog);
  }

  _showDetail(r, ev) {
    const now = Date.now() / 1000;
    const live = ev.start <= now && ev.end > now;
    const sub = cleanSub(ev);
    const name = this._channelConfig(r.title).label || r.title;
    const wrap = this._dbodyEl.parentElement;
    const before = this._detailEl.classList.contains("open") ? wrap.offsetHeight : null;
    this._dbodyEl.innerHTML = `
      <div class="dhead">
        <div class="info">
          <div class="dt"><span>${esc(ev.title)}</span></div>
          ${sub ? `<div class="ds">${esc(sub)}</div>` : ""}
          <div class="dm">${esc(name)} \u00b7 ${esc(this._fmt(ev.start))}\u2013${esc(this._fmt(ev.end))}</div>
        </div>
        ${this._config.entity ? `<button class="btn go"><ha-icon icon="mdi:television-play"></ha-icon>${live ? "Watch now" : "Go to channel"}</button>` : ""}
      </div>
      <div class="syn"></div>`;
    this._detailEl.classList.add("open");
    if (before !== null) this._glide(wrap, before);
    requestAnimationFrame(() => {
      const dt = this._dbodyEl.querySelector(".dt");
      const span = dt?.firstElementChild;
      if (!span) return;
      const over = span.scrollWidth - dt.clientWidth + 16;
      dt.classList.toggle("drift", over > 0);
      dt.style.setProperty("--drift", `${-Math.max(0, over)}px`);
      dt.style.setProperty("--drift-s", `${Math.max(4, over / 25)}s`);
    });
    this._loadSynopsis(r, ev);
  }

  // Descriptions come from Home Assistant, which keeps them once fetched.
  async _loadSynopsis(r, ev) {
    const key = `${r.title}|${ev.start}`;
    const cache = (this._synopses ||= new Map());
    let text = cache.get(key);
    if (text === undefined) {
      try {
        const msg = { type: "freeview_epg/synopsis", channel: r.title, start: ev.start };
        if (this._config.nid) msg.nid = Number(this._config.nid);
        text = (await this._hass.callWS(msg)).synopsis || "";
      } catch (err) {
        text = "";
      }
      cache.set(key, text);
    }
    if (this._selected?.event !== ev || !text) return;
    const el = this._dbodyEl.querySelector(".syn");
    if (!el) return;
    const wrap = this._dbodyEl.parentElement;
    const before = wrap.offsetHeight;
    el.textContent = text;
    this._glide(wrap, before);
  }

  // The grid shrinks as the description opens: keep the tapped programme's row visible.
  _keepInView(el) {
    const fix = () => {
      if (!el.isConnected) return;
      const box = this._scrollEl.getBoundingClientRect(), r = el.getBoundingClientRect();
      const top = box.top + 28; // below the sticky time ruler
      if (r.bottom > box.bottom) this._scrollEl.scrollTop += r.bottom - box.bottom + 4;
      else if (r.top < top) this._scrollEl.scrollTop -= top - r.top + 4;
    };
    requestAnimationFrame(fix);
    setTimeout(fix, 250);
    setTimeout(fix, 600);
  }

  // Size changes glide (0.2 s), as the design standard asks.
  _glide(el, from) {
    const to = el.scrollHeight;
    if (Math.abs(to - from) < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.style.height = `${from}px`;
    void el.offsetHeight;
    el.style.height = `${to}px`;
    clearTimeout(this._glideTimer);
    this._glideTimer = setTimeout(() => (el.style.height = ""), 220);
  }

  async _watch(r, el) {
    if (!r || !this._config.entity || !this._hass) return;
    const cfg = this._channelConfig(r.title);
    const data = cfg.action_data || {
      entity_id: this._config.entity,
      media_content_id: cfg.media_content_id || r.title,
      media_content_type: this._config.media_content_type,
    };
    const [domain, service] = (cfg.action || "media_player.play_media").split(".");
    const flash = (cls) => {
      el.classList.remove("ok", "err");
      void el.offsetWidth;
      el.classList.add(cls);
    };
    try {
      await this._hass.callService(domain, service, data);
      flash("ok");
      if (this._config.close_on_watch !== false) setTimeout(() => this._closePopup(), 350);
    } catch (err) {
      flash("err");
    }
  }

  // Once the TV has switched, close the popup the guide sits in, on this device only:
  // a browser_mod popup (popup-card or browser_mod.popup), or Home Assistant's own more-info dialog.
  _closePopup() {
    if (!this.isConnected) return;
    window.browser_mod?.service?.("close_popup", {});
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: "" }, bubbles: true, composed: true }));
  }
}

const LOGOS = new Map();
function logoInfo(url, done) {
  if (LOGOS.has(url)) return LOGOS.get(url);
  const info = { mono: false };
  LOGOS.set(url, info);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const w = 64, h = Math.max(1, Math.round((64 * img.naturalHeight) / img.naturalWidth));
      const cv = document.createElement("canvas");
      cv.width = w;
      cv.height = h;
      const cx = cv.getContext("2d");
      cx.drawImage(img, 0, 0, w, h);
      const d = cx.getImageData(0, 0, w, h).data;
      let seen = 0, clear = 0, colour = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) { clear++; continue; }
        seen++;
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        if (mx - mn > 40 || mx < 160) colour++;
      }
      info.mono = seen > 0 && clear > 0 && colour / seen < 0.05;
    } catch (e) {
      // Another origin without CORS: show the image as it is.
    }
    if (info.mono) done();
  };
  img.src = url;
  return info;
}

// Freeview often puts the broadcast date in the subtitle ("Late News: 27/12/2026"); drop it.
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
