# Old games that you already have

**Why:** Karst has old games that nobody sells anymore. He wants them in OpenClient, safe in his backup, and playable on his other devices. (30 December 2026)

**What Karst chose**
- Windows games in a folder, games on a disc image, and Flash games with a safe player.
- When you add one: a choice to move it into OpenClient's folder, and to put it in Steam as a non-Steam game that starts through OpenClient.

Most of this existed (`own.rs`, `programs.rs`, *Add to Steam*). This fills the gaps. Everything marked *(our call)* can still change.
Base: `tweak-drawers` (build 103). Branch: `own-games`.

## Goals
1. **One window to add a game**, with switches: move it, back up the whole game, add it to Steam.
2. **A Windows copy also works on Linux.** `windows.zip` in the backup can be downloaded on a Steam Deck and starts with Proton. The other way round too, for a Windows game that was added on the Deck. A Mac doesn't get them, because OpenClient has no Wine there.
3. **Saves land in the right place.** `~/Documents/Game` on Windows is `drive_c/users/steamuser/Documents/Game` in Proton's own folder.
4. **Moving is safe.** On the same drive it's one rename. To another drive: copy, compare every file, and only then delete the original.
5. **Removing a moved game asks what to do**, because it may be your only copy: put it back in a folder, or delete it.
6. **Flash** (`.swf`) starts with Ruffle, an ordinary app from its own GitHub page. OpenClient gets it by itself when a Flash game needs it.
7. **Disc images**: unpack, run the installer, point at the installed game. Or start it straight from the disc's files.

## Not in this version
- OpenClient doesn't look for, suggest or download old games. You bring the files.
- Copy protection stays what it is: no cracks, and no way around a disc check.
- DVDs with only the UDF layout, games on more than one disc, and music that's on the disc as audio tracks. OpenClient says so when it meets the first one.
- What an installer wrote in the Windows registry isn't in a copy. The window says that such a game may not start elsewhere.

## How
- `ProgramCopy.kind`: `windows`, `flash` or empty. `copy_for` picks the copy for this system first, and otherwise one that also works here. Copies from before this version have no kind; one in `windows.zip` counts as `windows`.
- `AppBox.moved_in`: the original lives in OpenClient's folder, so this computer still writes the backup copy. Only for this computer.
- A Flash game starts Ruffle's program, but stays the running app, so play time, Discord and Steam show the game. It can't reach the internet or other files (`flash.rs`). Ruffle names a save after the full path of the `.swf`. That path is different on every computer, so the backup only takes the part after it.
- `disc.rs` reads ISO 9660 and Joliet itself, also from `.cue`/`.bin`. So it works the same on every system, and doesn't need administrator rights.

## Approaches
1. **Fill the gaps in what exists (chosen).**
2. **A module for old games.** Modules can't move programs or start them with Proton, and that's on purpose: it would open that door for every module.
3. **Mount disc images with the system.** Needs other commands on every system, and rights that Gaming Mode doesn't give.

## Tests
- Copies for another system, and that a Mac doesn't get a Windows game.
- Moving: a file that changed on the way keeps the original; broad folders and OpenClient's own folders are refused.
- Save folders on both systems.
- The real Ruffle 0.8.0 on Linux. Discs made with `genisoimage`, a raw `.bin`, and damaged ones.
