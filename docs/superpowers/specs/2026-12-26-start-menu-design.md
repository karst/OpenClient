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
