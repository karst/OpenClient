# RCTSpace, pictures under a chevron, and making your own objects

Karst asked for this on 26 December 2026, for the OpenRCT2 module. The choices below are Claude's, unless it says otherwise.

## What he asked

- Install things from RCTSpace, like UCES (`rctmart.rctspace.com/downloads/uces.php`).
- See the picture or banner of a download inside the app, for example under a chevron.
- Make ride music, scenery groups and palettes in the app, like on `goes.rctspace.com`. Other sound files convert with FFmpeg, with a progress bar. Without FFmpeg, ask to install it.

## RCTSpace

- The download pages of RCT*Mart are plain tables. The module reads one page at a time, when you ask for it. No search: that would need all 50 or so pages.
- A zip can hold scenery (`.dat`), scenarios (`.sc6`), tracks (`.td6`) and parks (`.sv6`), in any folder. So `fs.download` got `roots`: file type -> folder. It also looks in zips inside the zip, because three old packs have those.
- Left out: Trainers & Utilities and the UCES installer (Windows programs). RollerCoaster Tycoon 3 files are shown, but can't be installed.

## Details under a chevron

- A list item with `open: true/false` gets a chevron. The module loads the details at that moment, so a list stays fast and the sites get few questions.

## Making objects

- Everything happens on the computer itself; nothing goes to GOES. The format comes from OpenRCT2's own objects and its source.
- An object is a zip (`.parkobj`), made with `fs.pack`, in `object/Own`. That folder is in the backup.
- Scenery is chosen from what is installed, with names from the files themselves. The module can unpack the old `.dat` format.
- A palette shows in one of your own screenshots: those are PNGs with a list of 256 colors, and the module replaces that list.
- FFmpeg: first the one on the computer, else a download from `BtbN/FFmpeg-Builds` after a yes, checked with its SHA-256. Considered: only pointing to a website (a dead end on a Steam Deck) and shipping FFmpeg with OpenClient (makes every update 150 MB bigger). On a Mac there is no such build, so there the question explains Homebrew.

## Pictures of scenery (asked later the same day)

- The module unpacks the sprites itself: from `.dat`, and from PNG or `$LGX` files in a `.parkobj` (`fs.readInside` with `bytes`).
- Colors that you choose while building show in red, yellow and brown, like in the game's own object list.
- Objects that borrow pictures from the original game's files (`$RCT2:`, `$G1`, `$CSG`) show only their name.
- The game's colors come from OpenRCT2's objects on GitHub once, and are kept in `OpenClient/colors.json`.

## Your files (asked by Karst the same evening)

- Subtabs: objects, saves, scenarios, tracks, plugins and screenshots always; landscapes, heightmaps, themes, title sequences, asset packs and replays only when there are any. Chat logs, crash reports and network keys stay out.
- A `.park` keeps its preview in part 0x39: a screenshot of 250 by 200 and a map. The rest is packed as one piece (gzip, or zstd in newer versions), so the app unpacks only up to that part (`fs.readPacked`).
- Music plays from Rust and not from the page, like the menu sounds. It has a small player (`Player.tsx`, `music.rs`) that stays everywhere in OpenClient, also on top of open windows, and that a controller can reach. The X stops the music. It also stops when a game starts.
- One long list, no pages (asked by Karst later that evening): `LongList.tsx` draws what you see plus one full screen above and below, and the module only has pictures for those lines. The names of objects are all read first, so search and *Kind* work on everything; `OpenClient/files.json` keeps them for the next time.
- `.sv6`, `.sv4` and `.td4` only show their file name and date; `.sc6` also its name and story.

## Not done

- Exporting a palette to `.bmp`, a priority or version number for objects, and editing an object that you made before (making it again with the same name replaces it).
