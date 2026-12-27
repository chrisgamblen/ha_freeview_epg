# Changelog

## v1.2.0

- **Closes after switching**: once the TV has switched channel, from **Watch now**, **Go to channel** or a channel logo, the popup the guide is in closes on that device. Set `close_on_watch: false` to keep it open

## v1.1.7

- **Same green as the Roborock popup**: the Watch button now uses the theme's success colour as it is, matching the Roborock popup's Clean button

## v1.1.6

- **Green Watch button**: "Watch now" and "Go to channel" are green, the colour for buttons that start something, as on the Roborock card

## v1.1.5

- **Description always in view**: `height` now caps the whole card, not just the grid. When you tap a programme, the grid makes room for its description and keeps the programme you tapped in view, so you don't have to scroll to find it

## v1.1.4

- **Scrolling on phones**: swiping up or down on the guide scrolls the page or popup again when the guide itself has nothing more to scroll

## v1.1.3

- **Progress meets the now line**: on programmes that began before the guide's left edge, the progress bar now ends at the now line, as it does on every other row

## v1.1.2

- **No more overlaps**: very short programmes no longer spill a few pixels over the next one

## v1.1.1

- **Fewer lines**: programmes no longer have outlines. Coming up has a faint fill and on now a lighter one, so only what you're watching and what you've tapped are outlined
- **Tidier slivers**: programmes too narrow to read, such as short fillers, no longer show a cut-off letter

## v1.1.0

The guide now follows the house design standard, opens instantly, and keeps working when Freeview doesn't.

- **Opens instantly**: Home Assistant keeps today's and tomorrow's guide in the background and saves it to disk, so it survives restarts and Freeview outages
- **Region set for you**: the integration suggests your region from Home Assistant's location, and you can change it by postcode. A card's `nid` is now optional
- **Programme descriptions**: tap a programme to read what it's about
- **Clearer at a glance**: finished programmes recede, what's on now has a light fill and progress bar, what's coming up is outlined, and the channel you're watching is marked in the primary colour
- **Theme colours throughout**: the now line uses the primary colour in place of red, and text sizes follow your theme
- **Tinted logos**: white channel logos take the theme's text colour. Set `tint: false` on a channel to keep its logo as it is
- **Smoother**: the grid updates in place without jumping, the detail panel glides open, and taps flash to confirm the TV changed channel
- **Status sensor and repairs**: a Freeview EPG sensor shows when the guide last updated, and a repair notice appears if Freeview fails for over a day
- **Websocket API**: cards read the guide over Home Assistant's websocket. The old REST address still works
- Removed: programme images (Freeview mostly sends channel idents) and the `show_past` option

## v1.0.0

First release of a Freeview TV guide for Home Assistant.

- **TV guide card**: a scrollable grid of programmes that opens at the current time
- **Tap to watch**: tap a channel to switch your TV to it (tested with Sony Bravia via `media_player.play_media`)
- **Regional listings**: pulls your region's guide from Freeview (East Anglia by default)
- **Built-in proxy**: the integration fetches the guide server-side, because Freeview blocks direct browser requests
- **No manual resources**: the integration loads the card automatically, so you don't need to add a dashboard resource
- **Popup ready**: works with `browser_mod` popups, for example from a mini-media-player shortcut
