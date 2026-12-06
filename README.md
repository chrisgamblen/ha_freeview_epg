# Freeview EPG for Home Assistant

A scrollable UK Freeview TV guide card for your dashboard. It opens at the current time and lets you tap a channel to switch your TV to it.

- **Card** (`custom:freeview-epg-card`): a grid of channels against time that opens scrolled to now, with a red now line, progress bars on what's on, and past programmes dimmed. The row for the channel your TV is on is marked.
  - Tap a channel logo to switch the TV to it.
  - Tap a programme to see its details, then tap **Watch now** or **Go to channel** to switch.
- **Integration** (`freeview_epg`): fetches the guide from Freeview in Home Assistant and serves a trimmed copy at `/api/freeview_epg`, so you don't need a separate Lovelace resource.
  - The Freeview API sends no CORS headers, so a browser can't call it directly.
  - Each day's guide is about 2 MB. It's cached for 30 minutes and cut down to your channels and time window (about 15 KB) before it reaches the browser.

Guide data comes from [freeview.co.uk](https://www.freeview.co.uk/tv-guide). This project isn't affiliated with Freeview.

---

## 🛠️ Installation

1. In Home Assistant, go to **HACS > Integrations**.
2. Click the three dots in the top right and select **Custom repositories**.
3. Add `https://github.com/chrisgamblen/ha_freeview_epg` as an **Integration**.
4. Click **Download** on the Freeview EPG repository.
5. Restart Home Assistant.
6. Go to **Settings > Devices & services > Add integration > Freeview EPG**. You can also leave `freeview_epg:` in `configuration.yaml`, which is imported automatically.
7. Reload your browser. The card is loaded on every dashboard automatically, so you don't need to add a resource. If you added `/local/freeview-epg-card.js` as a resource during a manual install, remove it.

---

## 📺 Example: popup from a mini-media-player shortcut

```yaml
- icon: mdi:television-guide
  type: service
  id: browser_mod.popup
  data:
    title: TV guide
    initial_style: wide
    content:
      type: custom:freeview-epg-card
      entity: media_player.bravia_xr_77a95l
      nid: 64304
      hours_before: 1
      hours_after: 6
      channels:
        - name: BBC ONE EastHD
          logo: /local/images/tv-channels/bbc-one.png
        - name: BBC TWO HD
          logo: /local/images/tv-channels/bbc-two.png
        - name: ITV1 HD
          logo: /local/images/tv-channels/itv.png
        - name: Channel 4 HD
          logo: /local/images/tv-channels/channel4.png
        - name: 5 HD
          logo: /local/images/tv-channels/channel5.png
        - name: ITV2
          logo: /local/images/tv-channels/itv2.png
        - name: CBBC HD
          logo: /local/images/tv-channels/cbbc.png
        - name: CBeebies HD
          logo: /local/images/tv-channels/cbeebies.png
```

**Caveat:** mini-media-player shortcuts can only make a normal service call. browser_mod treats that as a server call, so the popup opens on every registered browser_mod browser that has Home Assistant open, not only the one you tapped. If that matters, for example because of a wall tablet, add `browser_id: [<your phone's browser ID>]` under `data:`. You can find the ID under **Browser Mod** in the sidebar. Alternatively, open the popup from a separate `button-card` with `tap_action: action: fire-dom-event`, which only targets the current browser.

## 🗺️ Region (`nid`)

Regional channels such as BBC One and ITV1 differ by transmitter region. Find yours by opening
`https://www.freeview.co.uk/api/get-network-id?postcode=YOURPOSTCODE` and using the `network_id` it returns. For example, East Anglia is `64304` and London is `64257`.

Channel `name`s must match Freeview's titles exactly, for example `BBC ONE EastHD`, `ITV1 HD` or `5 HD`. On a Sony Bravia these are the same strings that `media_player.play_media` accepts as `media_content_id`, so tapping a channel works without any extra mapping. For other TVs, set `media_content_id` on each channel. If a name isn't in the guide, the card lists it underneath the grid.

## ⚙️ Card options

| option | default | notes |
|---|---|---|
| `nid` | `64304` | Freeview region |
| `entity` | none | media player to highlight and switch |
| `channels` | all channels | list of `name` (Freeview title), optional `logo`, `media_content_id` (defaults to `name`), `label` |
| `hours_before` / `hours_after` | `1` / `6` | width of the guide window |
| `px_per_minute` | `4` | horizontal zoom |
| `row_height` / `channel_width` | `56` / `96` | px |
| `height` | none | for example `70vh` to cap the height and scroll vertically |
| `show_past` | `true` | show programmes that have already finished |
| `refresh_minutes` | `15` | |

Channels that aren't on the TV tuner, such as HDMI inputs, are left out, because the guide has nothing for them.
