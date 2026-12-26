# Firefox with a controller, and tiles for streaming websites

Asked by Karst on 26 December 2026: a module that opens a browser which works completely with a controller, and tiles that open one website on the whole screen, without an address bar.

## Approaches

- **A Google TV emulator**: only Netflix in low quality, because copy protection needs a certified device. Not chosen.
- **Our own version of Firefox**: Google decides which browsers its copy protection trusts, and it would need a new build for every security update. Not chosen.
- **Mozilla's own Firefox with our extension** (chosen by Karst). It has to be the long-term version (ESR): that one accepts an extension that isn't in Mozilla's store, and lets it send real clicks and keys. Websites can ignore pretend clicks, for example for full screen.

## How it works

- OpenClient installs Firefox ESR from Mozilla's site and checks its SHA-256 (`links` and `sums` in `feed`). On Windows it unpacks the installer without running it.
- The module (`firefox/` on branch `modules`) puts the extension and `user.js` in a profile of its own (`{data}/profile`). The Firefox that somebody already has never sees them. OpenClient updates this Firefox, so its own updater is off (`distribution/policies.json`, through `data.files`).
- The extension reads the controller in the page. `page.js` finds what you can choose, `pad.js` does the buttons, the menu and the keyboard, `api/api.js` sends real input.
- `sites/*.json` describes a website: which links are tiles, where they play, where the info is. People can add their own in `OpenClient/sites`. Without a file, the general controls work.
- Firefox always starts with `--kiosk` (once: with a second one it forgets the address after it). A tile adds `moz-extension://<our id>/open.html#url=<address>&name=<name>`. From then on there's no address bar, no new empty tab, and no shortcut for it.

## Buttons (Karst's choice)

A: choose, on a tile play right away, in a video play and pause. X: info. B: back, or close a popup. Hold B: back to OpenClient. D-pad: next thing. Sticks: cursor and scroll. Y: address, or search on a tile's website, or skip the intro. A real mouse or keyboard makes everything disappear.

## What stays on one computer

Sign-ins, cookies and history. Only the list of websites and the site files are in the backup.
