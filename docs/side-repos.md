# Making a side repo

Put an `openclient-repo.json` in the root of a public GitHub repo. Anyone can then add it with the gear menu.
Add `"$schema"` with the address of [openclient-repo.schema.json](../schemas/openclient-repo.schema.json) and your editor will help you fill it in.

Each entry shows up in the module browser, where people pick the ones they want. Only those become a box. (With a single entry there's nothing to pick, so it's added right away.) The browser shows `name`, `by <author>` and `summary`, one line of at most 60 characters:

```json
{ "id": "my-game", "kind": "integration", "name": "My Game", "author": "you", "summary": "Mods and maps for My Game", ... }
```

`source` says what to install, and `module` adds its own screens. Both are optional.

### Shelves

The main page has three shelves: `games`, `media` (players and browsers) and `apps` (everything else). Say where yours goes:

```json
{ "id": "my-emulator", "shelf": "apps", "tiles_shelf": "games", ... }
```

`shelf` is for the app itself, and `apps` if you leave it out. `tiles_shelf` is for the tiles your module adds with `library.pin`, and `games` if you leave it out. The user can always move something to another shelf.

### A list of apps and games

With `apps` you suggest other repos. They get their own list in the browser, and adding one does the same as pasting its link. So it stays when somebody removes your repo later. Only list projects that publish files OpenClient can unpack. `entries` may be empty if your repo is only a list:

```json
"apps": [
  { "repo": "owner/some-game", "name": "Some Game", "author": "The Some Game team", "summary": "One line of at most 60 characters", "platforms": ["windows", "linux"], "shelf": "games" }
]
```

`repo` can also be a whole link, like `https://codeberg.org/owner/some-game`. Versions of OpenClient from before that skip such a line. Don't use whole links in `source` of `entries` yet: older versions then refuse your whole repo.

This `shelf` also counts for people who pasted the link of that repo themselves. Without it, OpenClient asks them.

If the project publishes snapshots in another repo, name it in `source.develop_repo`. The "Develop versions" switch then uses it.

`data` says how to keep the app's files in its own folder, next to the program. `{data}` becomes the path of that folder:

```json
"data": { "args": ["--user-data-path={data}"] }
```

Does it take that from an environment variable? Use `"env": { "MY_DATA": "{data}" }`. With `"os_env": { "windows": { "MY_DATA": "{data}" } }` a system gets another value.

Without it, OpenClient tries the ways many apps listen to: `XDG_DATA_HOME` and friends on Linux, `APPDATA` and `LOCALAPPDATA` on Windows. The user can switch this off per app, so also list the usual folder after `{data}` in `paths` and `backup`.

Can only one of the app be open, like a browser with its own profile? Then `"alone": true` closes it before a tile starts it again.

Does the app read a settings file that must be next to the program itself? Then `"files": { "settings/policies.json": "{}" }` puts it there before every start. Programs aren't allowed.

Does the app take a file to open, with options only after it? Then add `"args_last": true` to `data`.

Does it have an option to fill the screen? Put it in `"fullscreen"`, like `"fullscreen": ["-f"]`. It's only used when you play from Steam's Big Picture or on a Steam Deck in Gaming Mode.

Does the app crash on Linux when Steam starts it? Then try `"no_steam_layer": true`. The app then starts without Steam's own graphics layer.

Do your presses still go to the app on a Steam Deck while Steam's menu is open? Then it reads the buttons around Steam. With `"only_steam_pad": true` it only sees the controller that Steam makes. This works for apps that use SDL for controllers.

Does a controller act like a keyboard on Windows? That's Steam, when you opened OpenClient without it. With `"through_steam": true` Steam starts the app. That works if the app or OpenClient itself is in Steam's library, and Steam is open.

Does it need the files of another game? Then `data.find` fills in where they are, before the app starts. It looks in all Steam folders, in GOG's games and in `folders`, and never changes what's already filled in:

```json
"find": [{ "title": "My Game", "has": [["Data/main.dat"]], "file": "config.ini", "section": "general", "key": "game_path",
           "before": { "windows": ["{documents}/MyGame/config.ini"] } }]
```

`has` lists sets of files that must be in the folder, best set first. `before` lists older settings files, to take over what the user chose there.

`backup` says which files are saves, when the app keeps them outside its own folder or mixes them with downloads:

```json
"backup": {
  "folders": { "user": { "windows": ["{data}", "{documents}/MyGame"], "linux": ["{data}", "~/.config/MyGame"] } },
  "include": ["save/**", "track/**"],
  "items": [{ "title": "World", "match": "save/*" }]
}
```

Every folder that matches one of the `items` gets its own switch in the backup settings, with its size.

Does the app keep a list of what it downloaded, in a folder beside the downloads? Then `"by_hand": [{ "match": "mods/*.jar", "lists": ".index" }]` backs up only the files that no list mentions by name: the ones the user added.

### Apps that were already on the computer

People often had an app before they used OpenClient. With `before`, OpenClient finds it, and offers to move its saves and settings to `{data}` and to uninstall the old one:

```json
"before": {
  "folders": {
    "windows": [{ "from": "{documents}/My Game" }],
    "linux": [{ "from": "~/.local/share/my-game" }, { "from": "~/.config/my-game", "to": "Config" }]
  },
  "skip": ["Cache/**"],
  "programs": {
    "windows": ["My Game( [0-9.]+)?"],
    "linux": ["flatpak:org.example.MyGame", "system:my-game"],
    "macos": ["My Game.app"]
  }
}
```

- Only use this if the files in `from` have the same layout as in `{data}`. `to` is for a part that goes in a folder inside it
- `settings` lists `.ini` and `.cfg` files to compare one setting at a time: `{ "files": ["Config/*.ini"], "ignore": ["Window/*"], "together": ["Config/Pads.ini"], "names": { "Core/Backend": "Graphics" } }`. OpenClient's settings stay, except the ones that the person picks. `ignore` and `names` use `Section/Key`. In a `together` file, a whole section is one choice
- `programs` on Windows is a pattern for the whole name in the list of installed apps. On Linux, `system:` only mentions it: your package manager has to remove that one
- Nothing happens without the person's yes. OpenClient copies first, checks the copies, and points settings in `.ini` and `.cfg` files to the new folder

## Modules

A module is one JavaScript file. It runs in a sealed frame: no internet, no files, no access to OpenClient's page. For those it asks OpenClient, which checks the permissions you approved.
It can't draw by itself. It describes what it wants, and OpenClient draws that in its own style, so it works with a controller right away.

```js
openclient.render({
  badge: "3 mods",                                // on the card
  actions: [{ id: "sync", label: "Sync mods" }],  // a button in the top bar
  tabs: [{ id: "mods", title: "Mods", blocks: [
    { type: "heading", text: "Your mods" },
    { type: "text", text: "Pick one to start." },
    { type: "list", id: "play", items: [{ id: "a", title: "Mod A", subtitle: "1.0", action: "Play", more: [{ id: "remove", label: "Remove" }] }] },
    { type: "editor", id: "notes", label: "Notes", value: "" },            // a big text box with a Save button
    { type: "log", text: "..." },
    { type: "images", id: "shots", items: [{ id: "1", title: "Castle", image: { root: "shots", path: "1.png" } }] },
    { type: "secret", id: "curseforge" },                                 // lets the user fill in a key
    { type: "input", id: "search", label: "Search", value: "" },
    { type: "select", id: "sort", label: "Sort by", value: "new", options: [{ id: "new", title: "Newest" }] },
    { type: "toggle", id: "beta", label: "Beta versions", value: false },
    { type: "progress", label: "Syncing", value: 0.4 },
    { type: "colors", id: "water", label: "Water", items: ["#3f8fcb"] },     // you get "item" (which one) and "value"
    { type: "tabs", id: "kind", value: "a", options: [{ id: "a", title: "Parks" }] }, // tabs inside a tab
    { type: "button", id: "refresh", label: "Refresh" },
  ] }],
});

openclient.on("action", ({ id, item, value, action }) => { /* something was used. "action" is the id of a button from "more" */ });
openclient.on("refresh", () => { /* settings changed, or the app was installed, started or closed */ });
```

The user turns modules on and off in Settings > Modules. Tabs of a module with a `source` appear in that app's window.
A module without one, like a tool or a sound set, isn't in the library. Its tabs open from the Modules list.

## What a module can ask for

`await openclient.call(name, options)`

| Request | Permission | Result |
|---|---|---|
| `settings.get` | none | Values from the form that `settings_schema` describes |
| `system.info` | none | `{ os, controller }`. `controller` tells if one is connected |
| `fs.list { root, path }` | `fs:<root>_read` | `[{ name, dir }]`, or `null` if the folder doesn't exist |
| `fs.readText { root, path }` | `fs:<root>_read` | The file's text, up to 1 MB |
| `fs.download { url, root, path, sha256, sha512, unpack, ref }` | `net:<host>` and `fs:<root>_write` | Saves a file and returns the new paths. The hashes are optional. `replaces` names an older file to delete afterwards. `folder_with: "level.dat"` takes the whole folder with that file out of a zip. With `unpack: ["park"]`, `path` is a folder and only those types come out of the zip. With `unpack: ["zip"]` you get the zips inside a zip, also if `system.info` has `form: true` |
| `fs.pack { root, path, files }` | `fs:<root>_write` | Makes one zip, like a `.parkobj`. `files` is a list of `{ name, text }`, `{ name, data }` with base64, or `{ name, root, path }` for a file you may read. Check `system.info` for `make: true` first |
| `fs.readInside { root, path, name }` | `fs:<root>_read` | A text in a zip, up to 1 MB. With `bytes: true` you get any file as base64, up to 5 MB, if `system.info` has `inside: true` |
| `fs.readPacked { root, path, how, from, at, length }` | `fs:<root>_read` | A piece of something packed with `gzip` or `zstd` inside a file. `from`: where the packed part starts, `at`: where your piece starts after unpacking. At most 5 MB, as base64. This one, `sound.*` and the `tabs` block need `browse: true` in `system.info` |
| `sound.play { root, path, songs, title, item, at }` | `fs:<root>_read` | Plays an `.ogg`, `.wav` or `.flac` in OpenClient's music player, which stays while the user goes somewhere else. `songs`: `[{ name, title, by }]`, songs in a zip. Needs `player: true` in `system.info`. You get a `music` event with `{ item, n, paused }`, or `null` when it's over. Stops when a game starts |
| `sound.stop` | | Stops the song |
| `audio.import { root, path }` | `fs:<root>_write` | Lets the user pick songs, and gives `[{ path, title, size }]`, or `null`. They become `.ogg` files (Vorbis) in the folder `path`, with a progress bar. Without FFmpeg, OpenClient offers to download it. Remove them with `fs.remove` when you're done |
| `fs.writeText { root, path, text }` | `fs:<root>_write` | Also `fs.writeBytes { data }` with base64 |
| `fs.readBytes { root, path }` | `fs:<root>_read` | Base64, up to 5 MB. With `offset` and `length` you get a part of a larger file. `fs.readText` takes `tail: 5000` for only the end of a log |
| `fs.delete { root, paths }` | `fs:<root>_delete` | OpenClient asks the user first. Gives `false` if they say no |
| `backup.newest` | - | Gets the newest saves from your other computers, also for apps that this one shares a folder with. Use it before you start a game. Waits 12 seconds per app at most |
| `backup.items`, `backup.choose { item, on }` | `backup:choose` | What's in the backup of this app |
| `secrets.list` | none | Which keys are filled in: `{ curseforge: true }`. Never the key itself |
| `ui.openFolder { root, path }` | `fs:<root>_read` | Opens it in the file manager |
| `ui.show { tab }` | none | Switches to one of your tabs |
| `ui.notify { text }` | none | Shows a short message at the bottom of the screen for 8 seconds, with your app's name in front. Older versions of OpenClient give an error, so catch it |
| `ui.install` | none | Offers to install the app that your module belongs to. The user confirms it |
| `fs.rename { root, from, to }` | `fs:<root>_write` | A file or a folder. Never overwrites |
| `fs.copy { root, path, to: { root, path }, keep, title }` | `fs:<root>_read` and `fs:<to>_write` | Copies a file or folder over another one, with its dates. A big copy shows a progress bar at the top, with the text "Copying" and your `title`. What it replaces goes to `save-backups`, unless `keep` is `false`. Only while the app is closed. Check `system.info` for `copy: true` first |
| `fs.copy` with `fresh: true` | | Gives the copy the date of now, like for a save that you put back |
| `fs.download` with `roots: { dat: "objects", sc6: "scenarios" }` | `fs:<root>_write` for each folder | For a zip with different things in it: every file type goes to its own folder. Also looks in zips inside the zip. Returns `[{ root, path }]`. Check `system.info` for `roots: true` first. A link without a file name, like `/download/123`, needs `finalName: true`: the name then comes from where the site sends you |
| `fs.remove { root, path }` | `fs:<root>_write` | Only for files this module downloaded. With `paths: [...]` you remove many at once, if `system.info` has `roots: true` |
| `fs.import { root, path, types }` | `fs:<root>_write` | Lets the user pick a file, and copies it into the folder `path` |
| `library.pin { id, title, subtitle, args, artwork }` | `library:shortcuts` and `process:spawn` | Adds a tile to the main page. It starts this box's app with these `args`. The same `id` again changes the tile. `artwork` is what to look for on SteamGridDB, if that isn't the app itself |
| `library.pin` with `collection: "Name of the series"` | | Puts the tile in a collection: one cover for all tiles with the same name. With only one tile it stays a normal tile. The user can take it out, rename the collection or remove it, and that always wins. Older versions ignore it; `system.info` has `collections: true` if this one can do it |
| `library.unpin { id }` | `library:shortcuts` | Takes it away |
| `library.pins { ids }` | `library:shortcuts` | Which of these ids have a tile now |
| `files.list` | none | Everything this module downloaded: `[{ root, path, url, ref, here }]`. `here` is false after a restore: download it again |
| `net.fetch { url, json }` | `net:<host>` | The page's text, up to 5 MB. Only https. With `json` it sends that along (POST). With `form: { name: "text" }` it sends fields, like a form on a website, if `system.info` has `form: true` |
| `fs.hash { root, path }` | `fs:<root>_read` | `{ sha1, sha512, murmur2 }`: fingerprints to look a file up with |
| `ui.openUrl { url }` | `net:<host>` | Opens the page in the user's browser |
| `process.tool { tool, args }` | the helper is in `module.tools` | Runs a helper program that comes with the app, and gives `{ code, out, err }`. `"tools": { "saves": { "title": "Change your saves", "args": ["--saves"], "paths": { "windows": "tools/help.exe", "linux": "usr/bin/help" } } }`. The path is next to the app's program, or inside its AppImage. `args` in the manifest always go first. Not while the app runs. `system.info` has `tools: true` if this version of OpenClient can do it |
| `process.stopLeft` | `process:spawn` | Stops this box's own app if it still runs from before OpenClient closed. `system.info` has `left: true` then. Only on Linux |
| `process.launch { args, title, artwork, progress, log }` | `process:spawn` | Starts this box's own app. Does it open one game in there? Then give its name as `title`, so that Discord shows the game and not your app. `artwork` is what to look for on SteamGridDB, if that's another name. `{name}` in an argument becomes the full path of that folder. Does the app do a job without a window, and write lines like `progress 0.25 Building...`? With `progress: true` those become a progress bar, and the time doesn't count as play time. Does it write them to a file instead? Then add `log: { root, path }`. |
| `steamos.deckyStatus` | `steamos:decky:status` | `{ supported, installed, version }` |
| `steamos.offerScript { id }` | `steamos:scripts` | Shows a declared script to the user, who decides |

Files from `fs.download` are left out of backups, because they can be downloaded again. `ref` is a note to yourself about how.
Programs (`.exe`, `.sh` and so on) are always refused.

Folders and scripts must be listed under `paths` and `scripts` in the manifest, so the user sees them before saying yes.
If the code, permissions, folders or scripts change, the module turns off until the user approves it again.

## Keys

Does a site need a personal key? Declare it, and OpenClient adds it to your `net.fetch` and `fs.download` requests:

```json
"secrets": { "example": { "title": "Example key", "header": "x-api-key", "hosts": ["api.example.com"] } }
```

The user pastes the key in a `secret` block or under Settings > Modules. Your module can't read it, and it's only in a backup if the user switched that on.

## Apps that aren't on GitHub

Some projects publish on their own website. If that has a JSON page about the newest version, use `"type": "web_release"` with a `feed`:

```json
"source": { "type": "web_release", "repo": "owner/name", "asset_match": { "windows_x86_64": "-x64\\.7z$" },
  "feed": { "url": "https://game.org/latest.json", "hosts": ["dl.game.org"], "page": "https://game.org/download",
            "version": "tag", "date": "date", "files": "downloads", "file_url": "url" } }
```

`version`, `date`, `files` and `file_url` are the names that the page uses. OpenClient only downloads from `hosts`, over https.

Does the page only tell the version? Then give the address per system yourself. `{version}` becomes the newest version:

```json
"feed": { "url": "https://game.org/versions.json", "hosts": ["dl.game.org"], "page": "https://game.org/download", "version": "LATEST", "files": "none", "file_url": "none",
          "links": { "windows_x86_64": { "url": "https://dl.game.org/{version}/Setup.exe", "name": "game-{version}-windows-x86_64.7z" } },
          "sums": "https://dl.game.org/{version}/SHA256SUMS" }
```

- Some installers are a small program with a 7z behind it. End `name` with `.7z`, and OpenClient unpacks it without running it
- With `sums`, OpenClient checks the download with that list, and installs nothing if it doesn't match
- Older versions of OpenClient need `files` and `file_url`, and can't install such an app yet

### A new link for every version

Does the maker share a new MediaFire link for every version? Then add `paste` to `feed`. The user gets a *New version* button to paste the link. MediaFire only lets browsers in, so *Update* opens the page there. In the browser of a module with `module.download`, like Firefox in the `modules` list, the browser closes after the user starts the download, and OpenClient shows the progress. With another browser, OpenClient takes the zip from the Downloads folder when it's complete:

```json
"feed": { "url": "https://raw.githubusercontent.com/you/repo/HEAD/my-game/too-old.json", "hosts": ["www.mediafire.com"], "page": "https://my-game.example", "version": "version", "files": "files", "file_url": "url",
          "paste": { "file": "^My_Game.*\\.zip$", "start": "https://www.mediafire.com/file/abc123/My_Game_1.0.zip/file" } }
```

- `file` is a pattern for the name of the file, with `_` for spaces. Other files are refused. The last number in the name is the version
- `start` is the link to begin with. Only use links that the maker shared
- Versions of OpenClient before build 106 read `url` instead. Let that page say so, like `{ "version": "Needs a newer OpenClient", "files": [] }`

Windows games often keep their saves in a folder with their own name. In `backup.folders`, `{title}` is the title in the `Game.ini` of an RPG Maker game, and `{proton}` the user folder that Proton gives the game on Linux:

```json
"folders": { "saves": { "windows": ["%APPDATA%/{title}"], "linux": ["{proton}/AppData/Roaming/{title}"] } }
```

## A folder that the user chooses, and their own games

List it in `paths` as `"games": { "windows": ["{folder:games}"], "linux": ["{folder:games}"] }`. Then `ui.pickFolder { name: "games", title }` lets the user choose it (`start` is the folder where the window opens), and it works like any other path.

With `"own_games": { "folder": "games", "include": ["**/*.iso"] }` under `backup`, and the permission `games:backup`, the user can copy games to the backup folder one by one:

- `games.list` gives `{ folder, backup, games: [{ path, size, here, saved, saved_size, busy }] }`
- `games.save { path }` copies one to the backup, `games.forget { path }` removes that copy, `games.get { path }` brings it to this computer

Some games are a small file that needs others, like a `.json` with patches for another game. Copy those together with `games.save { path, pack: { text, with, without } }`:

- `with` is a list of `{ root, path }`: files, or folders with everything in them. `without` leaves things out again, like saves
- `text` goes in the small file on the other computer. There, `"{name}/...` at the start of a text between quotes becomes the full path of the folder called `name` in `paths`

`fs.size { with, without }` tells how large that is (`{ files, size }`). `fs.writeText` with `fill: true` fills in the same paths. Check `system.info` for `packs: true` first: older versions of OpenClient don't have this.

OpenClient shows a warning before the first copy. This never happens by itself, and deleting a game on one computer doesn't touch the others.

## Sharing files with another module

Can two modules of your side repo use the same files, like the save of a game that both can play? Then start a path with `{of:<id>}`, the own folder of that other entry, or use `{of:<id>:<name>}` for a folder that the user chose there:

```json
"paths": { "shared": { "windows": ["{of:my-emulator}/saves"], "linux": ["{of:my-emulator}/saves"] }, "games": { "windows": ["{of:my-emulator:roms}"], "linux": ["{of:my-emulator:roms}"] } }
```

- It only works for entries of the same side repo, and the user sees the full path before saying yes
- `system.info` has `partners: { "my-emulator": { here, installed, running } }`. Isn't it there? Then OpenClient is too old for this
- After `fs.copy` to a shared folder, the other module gets a `refresh`, and its backup runs. It works the other way around too

## The Folders tab

Every app has a tab that shows where its files are, with a button to open them. Add your own with `folders`, so people know what's in there:

```json
"folders": [{ "title": "Mods", "root": "user", "path": "mods" }]
```

`root` is one of your `paths`. Folders that don't exist yet aren't shown.

## The Launch button

Does your module have to get something ready before the app can start? Then add `"launch": "play"` to `module`. The Launch button of the app then sends the action `play` to your module, and your module starts the app with `process.launch`. Older versions of OpenClient start the app directly.

Is your app a browser? Then add `"links": "link"` to `module`. OpenClient then sends every link that you open to your module, as the action `link` with the address in `value`. Isn't the app installed yet, then OpenClient offers to install it. You can turn this off in Settings > OpenClient.

After the app closed, `system.info` tells how: `ended: { how, code, signal, secs, last }`. `last` has the last lines that it wrote, for example to show why it stopped.

## One thing at a time

Add `title: "My world"` to `openclient.render` while the user is looking at one thing inside the app. Your tabs then fill the window under that title. Leave it out again to go back.

## Going back

Give a button `back: true` and the B button of a controller (and Esc) presses it, instead of closing the window. Only the tab that the user sees counts. With `title` set, the back button on your first tab also works from your other tabs. Older versions of OpenClient ignore it.

## Tiles with their own page

Send `tiles: { "<id you pinned>": [tabs] }` along with `openclient.render` to fill the window of a tile. When the user opens a tile you get an `open` event with `{ tile }`. Actions from that window carry `tile` too.

List items can have an `image` (`{ root, path }` or `{ url }`), a switch (`on`, `onLabel`), and `more` buttons with a `confirm` text.

For a list with hundreds of lines or more, give `total` (how many there are), `from` (the number of the first line in `items`) and `what` (a text that changes when it's another list, like after a search). OpenClient then only draws the lines close to the screen, plus one full screen above and below. You get an `action` event with `{ id, near: { from, to } }` when that changes: render those lines, load their pictures, and forget the others. Also needs `player: true`.

A `drawer` block is a line with a chevron: `{ type: "drawer", id, item, label, note, open, inside }`. Put what's in it right after it, only while it's open. You get an `action` event with `{ item, open }` when the user presses it. `inside: true` makes it a smaller one, for in another drawer. Only if `system.info` has `drawers: true`.

A `tiles` block shows small boxes: `{ type: "tiles", id, columns, items: [{ id, title, image, badge, on }] }`, at most 100. With `wrap: true` they are switches with room for a longer name: change `on` yourself when you get the `action` event with `{ item }`. An item can have `hint: { text, warn, image }`, which shows next to the box that the user is on, with `warn` in red.

Give an item `open: false` and it gets a chevron. When the user presses it you get an `action` event with `{ item, open: true }`. Render again with `open: true` and `details: { text, images }` to show more below the line. That's the moment to load those details, not before. Pictures in `images` can have a `full` version, which shows when the user opens one. A picture can also be `{ data }`: a PNG that you made yourself, as base64.

## Changelog

Tell people what changed in your module. Put a text file in the repo and name it in the entry, next to `name`: `"changelog": "my-game/CHANGELOG.md"`. OpenClient shows it in *Settings > Changelog > Modules*.

```md
## 2026-12-25

- Mods can be sorted by name.
- Fixed: maps with a space in their name didn't start.
```

Every `##` starts a day or a version, and every `-` is one change. The newest goes on top. A new changelog doesn't ask people to approve the module again. OpenClient reads at most 100 KB of it.

## Sounds

A module can replace the menu sounds, with or without code of its own. Leave out the ones you don't want to change.

```json
"module": {
  "permissions": [],
  "sounds": { "move": "sounds/move.wav", "select": "sounds/select.wav" }
}
```

The names are `move`, `select`, `back`, `tab`, `toggle`, `launch`, `done` and `error`. Use .wav or .ogg files of at most 1 MB.
