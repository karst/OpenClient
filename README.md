# OpenClient test modules

Three modules to test [OpenClient](https://github.com/karst/OpenClient) with. In OpenClient, open the gear menu and add `karst/OpenClient@modules`.
Then turn on what you want under **Modules** in the gear menu. It first shows what each module wants to do.

| Module | What it does |
|---|---|
| **PrismLauncher** | Lists your Minecraft instances, starts them, and can put them on the main page. Installs modpacks and mods from Modrinth, and turns mods on and off. |
| **OpenRCT2** | Installs plugins from openrct2plugins.org and parks from New Element. Lists parks on RCTgo and opens their page. |
| **Retro sounds** | Replaces the menu sounds. An example of a module without code. |

## No code from other projects

These modules contain no code from PrismLauncher or OpenRCT2. OpenClient downloads both programs from their official releases and runs them as separate programs.
Both keep their files in their own folder inside `OpenClientApps`, through an option they officially have (`--dir` and `--user-data-path`).
The PrismLauncher module uses its documented command line options (`--launch`, `--show`, `--import`, `--dir`) and reads its settings files.

## Good to know

- **PrismLauncher:** sign in with your Microsoft account in PrismLauncher itself, once per computer. Modules can't see it, and it's never in a backup.
- **Mods and backups:** a backup keeps your worlds, settings and the *list* of mods. After restoring, the Mods tab has a button that downloads the mods again.
- **Mods that aren't from Modrinth** (CurseForge, or files you added by hand) can't be downloaded by this module. It tells you which ones.
- **OpenRCT2** needs the files of the original RollerCoaster Tycoon 2. It asks for them the first time.
- **RCTgo** asks programs not to use its download links. So you download in your browser, and *Add a downloaded file* puts the park in the game.

MIT licensed. Not affiliated with PrismLauncher, OpenRCT2, Modrinth, New Element, RCTgo or openrct2plugins.org.
