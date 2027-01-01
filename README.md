# OpenClient modules

Modules for [OpenClient](https://github.com/karst/OpenClient). In OpenClient, open the gear menu and add `karst/OpenClient@modules`.
Then pick the ones you want. OpenClient first shows what each module wants to do.

| Module | What it does |
|---|---|
| **PrismLauncher** | Makes and starts Minecraft instances, and puts them on the main page. Every instance has a page for its version, loader, mods, resource packs, shaders, worlds, servers, screenshots, notes, options and logs. |
| **OpenRCT2** | Installs plugins from openrct2plugins.org and parks from New Element, and scenery, scenarios, tracks and parks from RCTSpace. Downloads parks, scenarios, tracks and scenery from RCTgo. Shows pictures and descriptions. Makes your own ride music, scenery groups and palettes. Shows your own files, with pictures of objects and saves, and plays ride music. |
| **Dolphin** | Shows the GameCube and Wii games in a folder that you choose, and starts them. Every game has a page for its saves, save states, settings, textures, cheats, screenshots and notes. Mods with Riivolution patches are in the list too: put the `.json` that Dolphin makes (*Start with Riivolution Patches > Save as Preset*) in your games folder, and the files of the mod in Dolphin's `Load/Riivolution`. |
| **Ryubing** | Shows the Switch games in folders that you choose, starts them, and puts them on the main page. Keeps a copy of every save and mod in your backup, per game. Brings saves, mods, some settings and game folders over from Ryujinx, Yuzu, Suyu, Eden, Citron and Sudachi, which are only read. |
| **PokeV-Recomp** | Turns your own copy of Pokémon Scarlet or Violet into a PC program. Finds your game, update, DLC and mods in the Ryubing module, and uses the same save, with one backup for both. Needs OpenClient build 73 or newer. |
| **Firefox** | A browser that works completely with a controller, and tiles that open one website on the whole screen, like Netflix or your own Jellyfin server. Needs OpenClient build 91 or newer. |
| **Pokémon Unbreakable Ties** | A free fan game by SSamurai_98. Every version has a new MediaFire link: paste it, download the zip in your browser, and OpenClient installs it by itself. No code, only an entry in the list. Needs OpenClient build 107 or newer. |
| **Retro sounds** | Replaces the menu sounds. An example of a module without code. |

## No code from other projects

These modules contain no code from PrismLauncher, OpenRCT2, Dolphin, Ryubing or another emulator. OpenClient downloads these programs from their official releases (Dolphin from dolphin-emu.org, Firefox from mozilla.org, Ryubing from git.ryujinx.app) and runs them as separate programs.
They keep their files in their own folder inside `OpenClientApps`, through an option they officially have (`--dir`, `--user-data-path`, `--user` and `--root-data-dir`).
The PrismLauncher module uses its documented command line options (`--launch`, `--show`, `--import`, `--dir`) and reads its settings files.

## Good to know

- **PrismLauncher:** sign in with your Microsoft account in PrismLauncher itself, once per computer. Modules can't see it, and it's never in a backup.
- **Mods and backups:** a backup keeps your worlds, settings and the *list* of mods. After restoring, the Mods tab has a button that downloads the mods again. Files you add yourself are looked up on Modrinth and CurseForge by their fingerprint. If they aren't found there, the files themselves go into your backup.
- **CurseForge** only lets other apps in with a personal key. Request one at [console.curseforge.com](https://console.curseforge.com) and paste it in the Browse part. OpenClient stores it and adds it to requests; the module can't read it. Without a key, or when a maker only allows CurseForge itself, download in your browser and use *Add a downloaded file*.
- **Close PrismLauncher before changing versions, options or notes.** It keeps those in memory and would overwrite them.
- **Controls in Dolphin and Ryubing** are the same on all your computers: one set for controllers and Steam Deck, and one for mouse and keyboard. Every computer keeps using its own controller. You can switch this off per computer, on the Controls tab. Graphics settings stay on each computer.
- **OpenRCT2** needs the files of the original RollerCoaster Tycoon 2. OpenClient looks for them in Steam, GOG and older settings. If it can't find them, OpenRCT2 asks.
- **Dolphin** comes without games, and this module can't download any. Use copies of discs that you own. You can copy games to your own backup folder one by one, at your own risk: it may be against the rules of your cloud service. Never share that folder.
- **A, B, X and Y** in Dolphin and Ryubing can go by letter or by place, on the Controls tab. By letter, A in the game is A on your controller. In Ryubing, a game can also have its own choice, on its Mods tab.
- **Controllers in Ryubing** work right away if you use them through Steam, also the buttons of a Steam Deck. The keyboard works at the same time. Without Steam, choose your controller once in Ryubing.
- **Advice for Ryubing** compares the update, DLC and mods of a game with your other computers, shows what Ryubing's own list says about the game, and suggests settings for a Steam Deck or a computer. You can use them for one game. After a crash it says in plain words what Ryubing's log means, also on your other computers.
- **Ryubing** comes without games, and this module can't download any. Use copies of games that you own. Console keys and firmware are never copied, downloaded or backed up: you add your own in Ryubing itself. Ryubing makes the place for a save when you first start a game, so for a new game: start it once, close it, and the save goes in. This one needs a recent OpenClient test build (59 or newer).
- **PokeV-Recomp** comes without games too. For your own files it needs `prod.keys` of your own console. The module never touches that file, and has no access to Ryubing's folder with keys.
- **RCTgo** asks robots that go through a whole site to skip its download links. OpenClient only uses one when you press *Download*, for that one file. This needs the newest OpenClient test build.
- **RCTSpace** keeps the old downloads of RCT*Mart. Files for RollerCoaster Tycoon 3 and Windows programs, like trainers, can't be installed. This tab and *Make your own* need the newest OpenClient test build.

- **Firefox** is Mozilla's own long-term version (ESR), downloaded from mozilla.org into a folder of its own. The controls are an extension in there, see `firefox/extension`. It isn't in Mozilla's store, and only this version of Firefox accepts that. You sign in to websites once per computer: sign-ins and history are never in a backup, only your list of websites is.
- **Buttons for one website**: put a `.json` file in the folder *Your websites* > `sites` (Folders tab). The controls also work without one. [netflix.json](firefox/extension/sites/netflix.json) is an example:

  | Name | What it does |
  |---|---|
  | `match` | The websites it's for, like `["*.example.com"]` |
  | `tiles` | Links that A plays right away and X shows info of. `selector` finds the link, `id` takes the number out of it, and `$1` in `play` and `info` becomes that number |
  | `row`, `next`, `prev` | A row of tiles, and its arrows |
  | `also` | More things that you can choose |
  | `close`, `skip` | The buttons to close a window, and to skip an intro |
  | `seek` | `"keys"`: only use the arrow keys to skip 10 seconds, for a player that stops otherwise |
  | `player` | The start of the address of a video, like `"/watch/"`. B then also leaves the page |

Each module has its own `CHANGELOG.md`, which OpenClient shows in *Settings > Changelog > Modules*. Changed something that people notice? Add a line there under today's date.

MIT licensed. Not affiliated with Mozilla, PrismLauncher, OpenRCT2, Dolphin, Ryubing, Nintendo, Modrinth, New Element, RCTgo, RCTSpace or openrct2plugins.org.
