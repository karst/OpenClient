# OpenClient

A launcher for open-source games and apps, in the style of Steam Big Picture.
Paste the link of a project on GitHub or another Git site, and OpenClient installs the app, keeps it up to date and launches it.
It starts empty, so your library only holds what you add. Works with mouse, keyboard and controller, on Windows, Linux (also Steam Deck) and macOS.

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

**Your library**

- **Add from a Git site**: any public project on GitHub, GitLab or Codeberg that publishes its app under *Releases*, or on a site that a project runs itself with Forgejo, Gitea or GitLab. OpenClient picks the file for your system, and you can choose another one. It handles `.zip`, `.7z`, `.tar.gz`, `.tar.xz`, `.AppImage` and standalone `.exe` files, but not installers. Some sites block apps with a filter against bots. OpenClient tells you when that happens, and doesn't work around it.
- **Search**: lists of apps from the side repos you added, and a live search on GitLab, Codeberg and other sites you already use.
- **Your own games and apps**: add any program from your computer, a Flash game, or a game on a disc image. OpenClient starts it, counts its play time and backs up its saves. If you want, it moves into OpenClient's folder, and the whole program goes in your backup too. A Windows program from your backup also works on Linux, through Proton or Wine. OpenClient doesn't update these.
- **Launch**: with your own launch arguments, environment variables and working folder. On Linux, Windows apps can run through Proton or Wine if you have those.
- **Find things**: search, favorites, filters, and sorting by name, last played, recently added or most played.
- **Artwork**: covers come from SteamGridDB, once you add your own free API key. OpenClient asks which one it is when it isn't sure. You can pick another cover, banner, logo or icon per app, or use your own image.
- **Play time** for every app, added up over all your computers.

**Updates**

- **One place for all updates**: OpenClient checks when it starts and every 6 hours. Update one app, update everything at once, or let an app update by itself.
- **Checked downloads**: a file that doesn't match the fingerprint (SHA-256) its project published isn't installed.
- **Go back**: the previous version stays on your computer, so you can switch back if an update doesn't work.
- **Changelog**: the settings show what changed in OpenClient, in each of your modules, and in the apps you installed.
- **Develop versions**: a switch per app for betas, snapshots and nightlies.

**Your files**

- **Storage**: apps go in an `OpenClientApps` folder next to OpenClient. Add more locations in the gear menu, and move apps between them.
- **Own folders**: apps keep their saves and settings next to the program, instead of all over your computer. Not every app without a module listens to that.
- **Backup and sync**: sign in with your Google account, or choose a folder that your cloud app syncs or one on your NAS. Signing in also works on a Steam Deck: do it once in Desktop Mode. It holds your saves, play time, settings and list of repos, and normally nothing you can download again. You choose per app what goes in. On a new computer, choose *Restore a backup* on the first screen, and pick which apps and games you want there. The rest waits in *Settings > Backup > Browse your cloud*.
- **Typing on a Steam Deck**: choose a text box with A or by tapping it, or press Y to search, and Steam's keyboard opens by itself.
- **Show friends what you play**: Discord shows the name, picture and time of what's open, and nothing while you only look around. You can turn it off, also for one app.
- **Windows Start menu**: put OpenClient and the games in your Steam library in the Start menu, and start them through Steam from there.
- **Show in Steam**: a switch in the gear menu, under OpenClient, that adds OpenClient to your Steam library with its own artwork. Handy for Gaming Mode on a Steam Deck. It doesn't work with the Flatpak version of Steam.
- **Moves in what you already had**: if an app was on your computer before, OpenClient offers to bring over its saves and settings, and to uninstall the old one. This works for apps from a side repo that says where to look.

**Modules**

- **Extra screens for one app**, such as mods, downloads or separate tiles in your library. They use the same design and also work with a controller. A module can replace the menu sounds too.
- **You decide what a module may do**: it runs in a sealed frame, and you see the permissions it asks for before you turn it on.
- **Make your own** without changing OpenClient's code: put an `openclient-repo.json` in a GitHub repository, see [Making a side repo](docs/side-repos.md). To try some that exist, add `karst/OpenClient@modules`.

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
