# Freeview EPG for Home Assistant

A scrollable UK Freeview TV guide card for your dashboard. It opens at the current time and lets you tap a channel to switch your TV to it.

- **Card** (`custom:freeview-epg-card`): a grid of channels against time that opens scrolled to now. It uses your theme's colours throughout.
  - Finished programmes sit back in a darker shade, what's coming up has a faint fill, and what's on now has a lighter fill and a progress bar. Only the channel you're watching and the programme you've tapped are outlined.
  - The channel your TV is on is marked in the theme's primary colour.
  - Tap a channel logo to switch the TV to it.
  - Tap a programme to see its description and times, then tap **Watch now** or **Go to channel** to switch.
  - Once the TV has switched, the popup the guide is in closes.
  - White logos on a transparent background are tinted with the theme's text colour. Colour logos are shown as they are.
- **Integration** (`freeview_epg`): keeps your region's guide up to date in Home Assistant, so the card opens instantly.
  - It fetches today and tomorrow every 4 hours and just after midnight, and saves them to disk. After a restart, or while Freeview is down, the guide carries on from the saved copy.
  - Cards ask for only their channels and time window over Home Assistant's websocket, which is about 15 KB.
  - Descriptions are fetched when you tap a programme, and in the background for what's on now and next, then kept.
  - A **Freeview EPG** sensor shows when the guide last updated and how far ahead it reaches. If Freeview fails for over a day, a repair notice appears under **Settings > System > Repairs**.
  - The Freeview API sends no CORS headers, so a browser can't call it directly.

Guide data comes from [freeview.co.uk](https://www.freeview.co.uk/tv-guide). This project isn't affiliated with Freeview.

---

## 🛠️ Installation

1. In Home Assistant, go to **HACS > Integrations**.
2. Click the three dots in the top right and select **Custom repositories**.
3. Add `https://github.com/chrisgamblen/ha_freeview_epg` as an **Integration**.
4. Click **Download** on the Freeview EPG repository.
5. Restart Home Assistant.
6. Go to **Settings > Devices & services > Add integration > Freeview EPG**. It suggests your region from Home Assistant's location. Enter a postcode to use another region. You can also leave `freeview_epg:` in `configuration.yaml`, which is imported automatically.
7. Reload your browser. The card is loaded on every dashboard automatically, so you don't need to add a resource. If you added `/local/freeview-epg-card.js` as a resource during a manual install, remove it.

---

## 📺 Opening the guide

### Recommended: browser_mod more-info override

Use browser_mod's `custom:popup-card` to replace the TV's more-info dialog with the guide. Tapping the TV's mini-media-player card, or anything else that opens its more-info, then shows the guide on the device you tapped. It only appears on that device, and you keep all your shortcut buttons. The popup replaces the standard more-info, so put a mini-media-player with power and volume controls above the guide.

Add this card to any view of the dashboard that has your mini-media-player card. With `popup_card_all_views: true` it applies to every view, and popup-cards stay hidden on the dashboard itself.

```yaml
type: custom:popup-card
entity: media_player.bravia_xr_77a95l
title: TV guide
initial_style: wide
popup_card_all_views: true   # use it in every view of this dashboard, not just this one
popup_styles:
  # browser_mod's "wide" style sizes the content to 90vw. On phones 451-600px wide the
  # dialog is full screen, so that leaves a gap on the right. Let it fill the width there.
  - style: wide
    styles: |-
      @media (max-width: 600px) {
        ha-dialog > .content, ha-adaptive-dialog > .content { width: auto !important; }
      }
card:
  type: vertical-stack
  cards:
    - type: custom:mini-media-player
      entity: media_player.bravia_xr_77a95l
      icon: mdi:television
      source: icon
      group: true
      hide:
        icon: true
        prev: true
        next: true
    - type: custom:freeview-epg-card
      entity: media_player.bravia_xr_77a95l
      height: 60vh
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

The mini-media-player card's default `tap_action` is `more-info`, so you don't need to change it. If you've set a different `tap_action`, set it back to `action: more-info`.

### Alternative: a shortcut button calling `browser_mod.popup`

Under `shortcuts.buttons`, use `type: service`, `id: browser_mod.popup`, and `data: {title: TV guide, initial_style: wide, content: {type: custom:freeview-epg-card, ...}}`. A mini-media-player shortcut can only make a normal service call, which browser_mod runs as a server call. That means the popup opens on every registered browser that has Home Assistant open, unless you add `browser_id: [<this device's browser ID>]`.

## 🗺️ Region

Regional channels such as BBC One and ITV1 differ by transmitter region. The integration sets your region when you add it, and you can change it under **Settings > Devices & services > Freeview EPG > Configure**, by postcode or by number.

A card can show another region with `nid:`. Find a region's number by opening
`https://www.freeview.co.uk/api/get-network-id?postcode=YOURPOSTCODE` and using the `network_id` it returns. For example, East Anglia is `64305` and London is `64257`. Other regions are fetched when a card asks for them and kept for 30 minutes.

Channel `name`s must match Freeview's titles exactly, for example `BBC ONE EastHD`, `ITV1 HD` or `5 HD`. On a Sony Bravia these are the same strings that `media_player.play_media` accepts as `media_content_id`, so tapping a channel works without any extra mapping. For other TVs, set `media_content_id` on each channel. If a name isn't in the guide, the card lists it underneath the grid.

## ⚙️ Card options

| option | default | notes |
|---|---|---|
| `nid` | the integration's region | Freeview region, only to show a different one |
| `entity` | none | media player to highlight and switch |
| `channels` | all channels | list of `name` (Freeview title), optional `logo`, `media_content_id` (defaults to `name`), `label`, and `tint: false` to show a white logo as it is |
| `hours_before` / `hours_after` | `1` / `6` | width of the guide window |
| `px_per_minute` | `4` | horizontal zoom |
| `row_height` / `channel_width` | `56` / `96` | px |
| `height` | none | caps the whole card, for example `70vh`. The grid scrolls inside it and makes room for the description, so the description is always in view |
| `close_on_watch` | `true` | after a tap switches the TV, close the popup the guide is in (browser_mod or more-info), on that device only |
| `refresh_minutes` | `15` | how often the card asks Home Assistant for the guide (Home Assistant itself updates from Freeview every 4 hours) |

Channels that aren't on the TV tuner, such as HDMI inputs, are left out, because the guide has nothing for them.

## 🧰 For other cards

Other cards and scripts can read the guide over the websocket:

- `freeview_epg/guide` with optional `nid`, `start`, `end` (Unix seconds, up to 48 hours apart) and `channels` (a list of Freeview titles). It returns `{nid, start, end, channels: [{title, service_id, events: [{start, end, title, subtitle}]}]}`.
- `freeview_epg/synopsis` with `channel`, `start` and optional `nid`. It returns `{synopsis}`.

`GET /api/freeview_epg` with the same parameters still works for cards from version 1.0.0.
