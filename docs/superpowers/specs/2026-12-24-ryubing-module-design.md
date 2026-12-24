# Ryubing module, with saves from other emulators

**Why:** Karst wants a module for Ryubing like the one for Dolphin, that also takes over saves, settings and games from Ryujinx, Yuzu, Suyu and similar emulators.

**What Karst said (24 December 2026)**
- Adding Ryubing by its link works on his computer.
- Settings from Yuzu and similar: only the clear ones (resolution, language, region, docked mode, full screen).
- Games that were never started in Ryubing: ask the user.
- He also asked for the codes of the console to come over. That part isn't in this design, see "Left out".

Everything marked *(our call)* can still change. Karst approved it on 24 December 2026, and asked for the keys and firmware too. Those stay out.

## What you see

- A module like Dolphin's: your games with Play, Pin to the main page, play time, and per game its saves, mods, screenshots and notes. The backup has saves, mods, screenshots and notes, and games only if you switch that on. Settings stay on each computer, like Karst chose for Dolphin.
- A tab "From other emulators". It shows what was found: which emulator, which games have a save, how old it is, and which of the two is newer. You tick what comes over.
- Supported: Ryujinx, Yuzu, Suyu, and also Eden, Citron, Sudachi and Torzu, which store things like Yuzu. Portable copies: point to the folder yourself.

## Saves

- **Ryubing here is still empty, and you have Ryujinx:** its saves, mods and settings come over as a whole. Ryubing continues from the same files.
- **Otherwise:** per game. Ryujinx and Ryubing number their save folders, and the number for a game differs per computer. `ExtraData0` in each folder says which game and which user it belongs to. Yuzu and similar use the id of the game as the folder name.
- Ryubing has to be closed. The save that's replaced goes to `save-backups` first, the copy is checked, and only then it takes its place. If something fails, the old one is put back.
- More than one user in the old emulator? Then you choose which one.
- **Never started in Ryubing:** the module asks, per game: "Start it once now", "Later", or "Leave it out". After you close the game, its save goes in. Opening the game's save folder from Ryubing's own menu also makes the place, without starting the game. The module never writes in Ryubing's list of saves (`imkvdb.arc`) itself. *(our call: a mistake there can break other saves, and it can't be tested here)*

- **Between your computers:** the numbered folders can't be synced, because the same number can be another game there. The module keeps one copy per game in `OpenClient/saves/<game>`, and only that goes in the backup. It's renewed after Ryubing closes, and put in place on the other computer when Ryubing is closed there.

## Settings

- From Ryujinx: everything, if Ryubing here is still empty.
- From Yuzu and similar: resolution, language, region, docked mode and full screen, from `qt-config.ini` to `Config.json`. You see both values and pick per setting. Values that Ryubing doesn't have are skipped, and the module says so. Controllers you set again.

## Games

- The module reads which game folders the other emulators use, and offers to use them in Ryubing. Nothing is copied or moved.
- The name of a game comes from what Ryubing knows about it, or else from the file name.

## Left out

- **Keys and firmware of the console.** The module doesn't copy, download or ask for them, and skips them when it takes over a Ryujinx folder. They open the protection on games, and the plan of this project says OpenClient has no tools for that. You add your own in Ryubing itself, once.
- Downloading games.
- Save states, shader caches and controller settings of Yuzu and similar: they only work there.

## Rules

- The old emulators are only read. This module never removes them or their files. That also protects the files that it skips.
- A copy of OpenClient's own rule: nothing outside the folders that the module lists, and you approve its permissions first.

## How it's built

- Module: `ryubing/index.js`, with its own list on the branch `ryubing`, because its source is a whole link. Builds up to 49 would refuse the entire existing list. It can move to `modules` when all computers are updated. *(our call)*
- Source: `https://git.ryujinx.app/projects/Ryubing`. Starts with `--root-data-dir {data}`.
- New in OpenClient: `fs.copy` between two folders of a module (keeps dates, checks the copy, keeps what it replaces), and choosing more than one folder with games.
- Ryubing that you already added by its link becomes the same app, like with other modules.

## Approaches

1. **The module converts per game, and Ryubing makes the place for a save (chosen).** Safe, and one extra start for new games.
2. **Write Ryubing's list of saves ourselves.** No extra start, but one mistake can hide or break every save.
3. **Let the emulators share one folder with links.** Nothing to copy, but two emulators then write in the same save, and Windows makes links difficult.

## Tests

- Made-up folders of each emulator: found, compared, converted, and put back after an error.
- Two users, a game without a save, a save that's newer in Ryubing, Ryubing still open.
- No file with keys or firmware is ever copied.
- By hand, by Karst: one real save from each emulator he has.
