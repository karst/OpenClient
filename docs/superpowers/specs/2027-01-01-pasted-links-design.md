# Games with a new link for every version (Unbreakable Ties)

**Why:** Karst wants Pokémon Unbreakable Ties in OpenClient. Its maker puts every version on MediaFire and shares the link on X. Each version has another link. (1 January 2027)

**What Karst chose**
- OpenClient downloads the game itself, with a progress bar. MediaFire refused that (see below), so now the browser downloads it and OpenClient does the rest.
- He pastes the link of a new version. No list on GitHub, and no key for X.

Everything else here is our call and can still change.
Base: `own-games` (build 105). Branch: `unbreakable-ties`.

## Goals
1. An entry in the module list, on the Games shelf, that starts with version 0.2.
2. *New version*: paste a link, and OpenClient reads the version from the name of the file. Then: download in the browser, unpack, swap, and keep the version before it.
3. Starts by itself with Proton on Linux.
4. Saves in the backup, in the same place for Windows and Linux.

## Not in this version
- Finding new versions by itself. X asks for an account with a paid key, and on 1 January 2027 the maker's Pastebin and Bluesky didn't have the new versions.
- A Mac version.
- Seeing that the maker replaced a file but kept the number.

## How
- `feed.paste` in a side repo: `file` (what the file must be called) and `start` (the first link). `pasted.rs` reads links. Only MediaFire, and links of t.co, because that's what you get when you copy one on X.
- The link you pasted always wins over `start`. It goes to your other computers.
- MediaFire answers programs with error 403 (seen by Karst on 1 January 2027, with build 106). OpenClient says honestly who it is, and doesn't pretend to be a browser. So *Install* and *Update* open the page in the browser, and OpenClient looks in the Downloads folder every 2 seconds, for 3 hours at most, until a zip with the right name and version can be opened. It never opens the browser by itself: not for *Update all*, and not for automatic updates. The zip stays in Downloads, because it's the user's.
- `{title}` in a folder is the title in the game's own `Game.ini`, and `{proton}` the pretend user folder of Proton. Games made with RPG Maker name their save folder after that title.
- Older versions of OpenClient read `url` instead, which says that they're too old.

## Going on without the window (2 January 2027, asked by Karst)
He pressed *Download*, closed Firefox, and that stopped the download. He wants: the browser closes by itself, the progress shows in OpenClient, the file goes in a folder of ours, and nothing is left behind.

- `handover.rs` writes `OpenClient/download.json` in the folder of our Firefox: the file that we wait for. The extension (`handOver` in `api.js`) sees when the user starts exactly that download, stops it there, writes the address in `download-found.json`, and closes Firefox.
- OpenClient then starts the same Firefox with `--headless` and an empty profile (`module.download` in the side repo), with that address. It saves in `downloads/<app>--browser/file`. The size of that file is the progress.
- So the user can use Firefox in the meantime, and Steam sees that it's closed.
- Does nothing come in for 90 seconds? Then it stops and says so, and the next time the browser stays open (`keep_browser`).
- It's a real Firefox and says so. The user still presses *Download* and does every check of the site; nothing here does that for them.
- Another browser can't do this. Then the Downloads folder is watched, like before. A zip that came in while we waited is removed after installing; one that was there already stays.

Not chosen: downloading the address with OpenClient itself (MediaFire may refuse that too, and we don't pretend to be a browser), and hiding the window of the same Firefox (then you can't use Firefox until it's done, and Steam thinks that a game is running).

## Approaches
1. **A small addition to apps from a website (chosen).** Updates, going back and saves already work there.
2. **A module.** Modules can't install programs, on purpose, and download at most 300 MB.
3. **Add it as an own game.** Works today, but every version is then work by hand.

## Not checked yet
The real zip: its size was seen on MediaFire's page, but Claude's server can't reach that site. So the program's name, `Game.ini` and the save folder follow how games with Pokémon Essentials normally work.
