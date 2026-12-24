# OpenClient

A launcher that keeps open-source games and apps from GitHub and other Git sites up to date, in the style of Steam Big Picture.
It starts empty: you add repositories, and OpenClient installs, updates and launches what's in them.
Works with mouse, keyboard and controller.

![The OpenClient library: a grid of game covers with a search box, filters and button hints](docs/screenshot.png)

## Download

Every change is built automatically and published as a pre-release on the [Releases page](https://github.com/karst/OpenClient/releases). Take the top one:

- **Windows:** the file ending in `-setup.exe` installs it. The one ending in `-portable.exe` runs without installing.
- **Linux and Steam Deck:** the `.AppImage` runs on most systems. Make it executable first: right-click > Properties > Permissions, or `chmod +x OpenClient*.AppImage`. There's also a `.deb` for Debian and Ubuntu, and a small `.tar.gz` that you unpack anywhere and start with `./openclient`. That one uses WebKitGTK 4.1 from your system, which a Steam Deck normally doesn't have, so take the `.AppImage` on a Steam Deck.
- **Arch Linux:** the `.AppImage` works here too. To let pacman manage it, build the `openclient-git` package yourself, see [packaging/aur](packaging/aur/README.md).
- **macOS:** the `.dmg` is for Apple Silicon. It can appear a while after the other files.

After that, OpenClient updates itself: a button at the top appears when there's a new build.
(The `.deb` and the Arch package are the exceptions: download the new `.deb`, or build the Arch package again.) Builds marked `-test` come from unfinished work. OpenClient only offers those if you turn on *Test versions* in the gear menu.

These are test builds and they aren't signed, so Windows and macOS show a warning the first time.

## What it does

- **More than GitHub**: paste a link to a project on GitHub, GitLab or Codeberg, or on a site that a project runs itself with Forgejo, Gitea or GitLab. Some sites block apps with a filter against bots. OpenClient tells you when that happens, and doesn't work around it.
- **App browser**: lists of apps from the side repos you added, and a live search on GitLab, Codeberg and other sites you already use.
- **Your own apps**: add any program from your computer. OpenClient starts it, counts its play time and backs up its saves. If you want, the whole program goes in your backup too. OpenClient doesn't update these, and never deletes them.
- **Play time** for every app, added up over all your computers.
- **Develop versions**: a switch per app for betas, snapshots and nightlies.
- **Storage**: apps go in an `OpenClientApps` folder next to OpenClient. Add more locations in the gear menu, and move apps between them.
- **Own folders**: apps keep their saves and settings next to the program, instead of all over your computer. Not every app without a module listens to that.
- **Backup and sync**: sign in with your Google account, or choose a folder in Dropbox, another cloud app or on your NAS. Signing in also works on a Steam Deck: do it once in Desktop Mode. It holds your saves, play time, settings and list of repos. Things you can download again stay out, unless you switch on a copy of your own app. You choose per app what goes in, down to a single Minecraft world. On a new computer, choose *Restore a backup* on the first screen, and pick which apps, games and ROMs you want there. The rest waits in *Settings > Backup > Browse your cloud*.
- **Show in Steam**: a switch in the gear menu, under OpenClient, that adds OpenClient to your Steam library with its own artwork. Handy for Gaming Mode on a Steam Deck. It doesn't work with the Flatpak version of Steam.
- **Modules** add screens for one app, such as mods or downloads, and can replace the menu sounds. To try some, add `karst/OpenClient@modules`: PrismLauncher, OpenRCT2 and a retro sound set.

## Run it from source

You need [Node.js](https://nodejs.org) 22 or newer, [Rust](https://rustup.rs), and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system
(on Windows: "Desktop development with C++" in the Visual Studio installer). On Linux also install `libudev-dev` and `libasound2-dev`.

    npm install
    npm run tauri dev      # start while developing; UI changes show up right away
    npm run tauri build    # make an installer in src-tauri/target/release/bundle

The first start compiles hundreds of Rust packages and takes several minutes. Later ones take seconds.

## Tests

    npm test                       # UI logic
    cd src-tauri && cargo test     # downloads, updates, rollback, permissions, sync

## Controls

| | Keyboard | Xbox / Steam Deck | PlayStation |
|---|---|---|---|
| Move | Arrows | D-pad or left stick | D-pad or left stick |
| Select / Back | Enter / Esc | A / B | ✕ / ○ |
| Close OpenClient, on the main page | Esc, then Enter | B, then A | ○, then ✕ |
| Gear menu | F1 | Menu | Options |
| Next / previous filter or tab | F2 / Shift+F2 | RB / LB | R1 / L1 |
| Sort | F3 | View | Create |
| Artwork | F4 | RT | R2 |
| Box options | F6 or right-click | X | □ |
| Search | F7 or Ctrl+F | Y | △ |
| Full screen | F11 | | |

## Where things are stored

**Your apps** are in `OpenClientApps` next to OpenClient itself, unless that folder is protected (like `/usr/bin`). Then they're in the data folder below. You can add other locations in *Settings > Storage*.

**OpenClient's own files**, like settings and covers, are in the data folder. To put them somewhere else, choose *Move* in *Settings > Storage*. Normally it's:

- Windows: `%APPDATA%\openclient`
- Linux: `~/.local/share/openclient`
- macOS: `~/Library/Application Support/openclient`

If you moved it, a small file called `location.json` stays there, so OpenClient knows where to look. When sync replaces a save, the old one goes to `save-backups` in the data folder.

API keys go in your system's keyring. If there is none (common in Steam Deck Gaming Mode), they go in a file in the data folder that only you can read.

## More

- [How OpenClient works](docs/how-it-works.md): a tour of the code for beginners
- [Making a side repo](docs/side-repos.md): `openclient-repo.json` and UI modules

[Privacy](https://karst.github.io/OpenClient/privacy.html): OpenClient has no server. Your backup goes straight from your computer to the place you choose.

MIT licensed. Not affiliated with Valve or SteamGridDB.
