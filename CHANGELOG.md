# Changelog

## v1.0.0

First release of a Freeview TV guide for Home Assistant.

- **TV guide card**: a scrollable grid of programmes that opens at the current time
- **Tap to watch**: tap a channel to switch your TV to it (tested with Sony Bravia via `media_player.play_media`)
- **Regional listings**: pulls your region's guide from Freeview (East Anglia by default)
- **Built-in proxy**: the integration fetches the guide server-side, because Freeview blocks direct browser requests
- **No manual resources**: the integration loads the card automatically, so you don't need to add a dashboard resource
- **Popup ready**: works with `browser_mod` popups, for example from a mini-media-player shortcut
