# OpenClient

A launcher that keeps open-source games and apps from GitHub up to date, in the style of Steam Big Picture.
It starts empty: you add GitHub repositories, and OpenClient installs, updates and launches what's in them.
Works with mouse, keyboard and controller.

![The OpenClient library: a grid of game covers with a search box, filters and button hints](docs/screenshot.png)

## Download

Every change is built automatically and published as a pre-release on the [Releases page](https://github.com/karst/OpenClient/releases). Take the top one:

- **Windows:** the file ending in `-setup.exe` installs it. The one ending in `-portable.exe` runs without installing.
- **Linux and Steam Deck:** the `.AppImage` runs on most systems. Make it executable first: right-click > Properties > Permissions, or `chmod +x OpenClient*.AppImage`. There's also a `.deb` for Debian and Ubuntu.
- **macOS:** the `.dmg` is for Apple Silicon. It can appear a while after the other files.

These are test builds and they aren't signed, so Windows and macOS show a warning the first time.

## Run it from source

You need [Node.js](https://nodejs.org) 22 or newer, [Rust](https://rustup.rs), and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system
(on Windows: "Desktop development with C++" in the Visual Studio installer). On Linux also install `libudev-dev`.

    npm install
    npm run tauri dev      # start while developing; UI changes show up right away
    npm run tauri build    # make an installer in src-tauri/target/release/bundle

The first start compiles hundreds of Rust packages and takes several minutes. Later ones take seconds.

## Tests

    npm test                       # UI logic
    cd src-tauri && cargo test     # downloads, updates, rollback, permissions

## Controls

| | Keyboard | Xbox / Steam Deck | PlayStation |
|---|---|---|---|
| Move | Arrows | D-pad or left stick | D-pad or left stick |
| Select / Back | Enter / Esc | A / B | ✕ / ○ |
| Gear menu | F1 | Menu | Options |
| Next / previous filter or tab | F2 / Shift+F2 | RB / LB | R1 / L1 |
| Sort | F3 | View | Create |
| Artwork | F4 | RT | R2 |
| Box options | F6 or right-click | X | □ |
| Search | F7 or Ctrl+F | Y | △ |
| Full screen | F11 | | |

## Where things are stored

- Windows: `%APPDATA%\openclient`
- Linux: `~/.local/share/openclient`
- macOS: `~/Library/Application Support/openclient`

API keys go in your system's keyring. If there is none (common in Steam Deck Gaming Mode), they go in a file there that only you can read.

## More

- [How OpenClient works](docs/how-it-works.md): a tour of the code for beginners
- [Making a side repo](docs/side-repos.md): `openclient-repo.json` and UI modules

MIT licensed. Not affiliated with Valve or SteamGridDB.
