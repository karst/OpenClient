# OpenClient and your Steam library in the Windows Start menu

Asked by Karst on 26 December 2026: start OpenClient through Steam from Start or Start11, without the hassle of adding Steam games there by hand. He chose his whole Steam library, on a page of its own.

- Settings > Start menu, only on Windows: a switch for OpenClient, and one per game. Search, *Add all* and *Remove all*.
- Each one is a `.url` file with `steam://rungameid/<number>` in the Start menu's folder, the same kind that Steam makes. OpenClient sits beside the other programs, games in the folder `Steam library`.
- "Whole library" is what Steam installed here (`appmanifest_*.acf`) and what was added by hand (`shortcuts.vdf`). Games that aren't installed don't show: Steam has no simple list of their names on the computer.
- Turning on OpenClient also turns on *Show in Steam*, because Steam can only start what's in its list.
- Icons: the ones Steam gave to Windows, else the entry's own icon, else its program. A PNG becomes an `.ico` in `start-menu/` in the data folder.
- Only files with a Steam link in our own folder are ever changed or removed.

Not chosen: `.lnk` files (need more Windows code for the same result), and pinning (Windows doesn't let programs do that).

## Changed on 27 December 2026

Karst uses Start11 v2, and it showed nothing. On his PC it also left out the `.url` files that Steam itself made, so the kind of file was the problem. Now they are `.lnk` files to a tiny program per game. He uses Start11's own tiles and asked for art, and that only works with a program per game: Start11 reads `<program>.VisualElementsManifest.xml` next to it, if `LoadTiles` is `1` in `HKCU\SOFTWARE\Stardock\Start8\Start8.ini\Start8`. Karst turns that on himself with a switch on the page.

## The Steam group in Start11, 27 December 2026

Asked by Karst. He chose: the group follows what's turned on, and tiles that he moved or resized stay as they are. The format comes from exports of his own Start11 v2 (MenuMode 2, its Windows 10 style): `Groups`, `GroupContents\\<group>` and `Start8\\CustomTiles`. Tested on his PC with a script: Start11 showed our tiles only after `explorer.exe` restarted, and the file next to the program gave no pictures there, but `CustomTiles` did. Other styles use `Groups11` and get no group. A tile in the group is medium. OpenClient never restarts the desktop by itself: there's a button, because open folder windows close.
