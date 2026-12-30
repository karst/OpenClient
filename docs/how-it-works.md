# How OpenClient works

A tour for someone who is learning. Open the files next to this page while you read.

## Two halves

- **The backend** (`src-tauri/src`, in Rust) does everything that touches your computer: downloading, unpacking, starting games, reading controllers.
- **The frontend** (`src`, in TypeScript with React) draws the screen. It's a web page inside a normal window. Tauri provides that window.

The halves only talk in two ways:

1. **Commands**: the frontend asks, the backend answers. `api.install(id)` in `src/api.ts` runs `install_box` in `src-tauri/src/lib.rs`.
2. **Events**: the backend announces something by itself, like download progress. `src/state/store.ts` listens for those.

## Follow one click: Install

1. `BoxModal.tsx`: the button calls `api.install(box.id)`.
2. `lib.rs`, `install`: marks the box as busy and asks GitHub, or another Git site (`sites.rs`), for the newest release (`repos.rs`).
3. `repos.rs`, `choose`: picks the file for your system.
4. `installer.rs`, `download`: saves it as a `.part` file. If the connection drops, the next try continues from there.
5. `installer.rs`, `install`: calculates the file's SHA-256, a fingerprint, and compares it with the one the project published. A difference means the file was damaged or changed, so it stops.
6. `BoxDir::install`: unpacks into `staging/`, copies your saves in, then renames the folders. Renaming is nearly instant, so there's almost no moment where things can break halfway.
7. `lib.rs` sends "changed", the frontend asks for the new data, and React redraws.

## Why updates are safe

Each app has its own folder:

    current/    what you play
    previous/   the version before it
    staging/    a new version being prepared
    data/       the app's own settings and saves
    kept/       your files from the program folder, after uninstalling

If anything fails while preparing, `current/` was never touched. If a new version closes with an error within 20 seconds, OpenClient offers to go back.
Your files are recognised by comparing the folder with the list of files that the release contained (`current.files.json`). Saves inside the app's folder are copied along, so an app with many gigabytes of them takes longer to update.

## More than one kind of Git site

GitHub, GitLab and Forgejo each answer in their own way. `sites.rs` translates those answers to the same `Release`, so the rest of the code doesn't notice where an app comes from. In programming that's called an *adapter*. `RepoRef` holds which site a repo is on, and `None` means GitHub.

## How sync works

The backup is a normal folder. Dropbox, your NAS or another cloud app does the copying between computers, so OpenClient needs no login.

    OpenClient Backup/
      devices/<computer>.json   what one computer knows: repos, settings, play time, list of saves
      files/ab/abcdef...        the saves, named after their SHA-256

1. Read the file of every computer. For each item, the newest change wins. (`merge` in `sync.rs`)
2. Compare three versions of each save: here, in the backup, and *what it was after the last sync*. That third one tells us who changed it. (`sync_saves`)
3. Changed here: copy it to the backup. Changed there: copy it to this computer. Changed on both: keep the newest, and put the other in `save-backups`.
4. Write our own file. Computers never write each other's file, so they can't damage it.

Every world, folder and so on is an *item* with its own switch. New ones are added by themselves. Is one larger than the limit in the settings? Then OpenClient asks, once. (`totals` in `sync.rs`)

What counts as a save? Everything in the app's folder that wasn't in the release (`current.files.json` again), minus what modules downloaded, minus programs and game data. Apps normally keep their files in `data/`. Those that insist on another place need a folder in their Settings tab, or in the repo's manifest.

Play time is kept per computer and then added up. That way, syncing twice never counts anything twice.

### Your own apps

A program that you added yourself is a box like any other, of kind `own`. Its `installed.executable` is the full path on this computer, and that path never goes in the backup. The list of repos in the backup has it as `local:<name>`, so the same name is the same app on all your computers. (`own.rs`)

The switch for the whole program makes one zip per system, in `programs/<app>/`. It only goes one way: the computer where you switched it on writes it, the others can only download it. (`programs.rs`) The zip says what kind of program it is, so Linux can also use one from Windows. (`copy_for` in `own.rs`)

A save folder is remembered like `{documents}/My Game`. On Linux, a Windows game looks for that in the pretend Windows of Proton, so OpenClient puts the save there. (`saves_here` in `own.rs`)

Moving a game into OpenClient's folder is one rename on the same drive. To another drive it's a copy, then every file is compared, and only then the original goes. (`moving.rs`)

Flash games start through Ruffle, but the game stays the app that's running. (`flash.rs`) Disc images are read by OpenClient itself, block by block. (`disc.rs`)

### Picking modules

A side repo can offer many things. OpenClient remembers that list (`Repo.entries`) and only makes a box for what you pick in the module browser. Your picks go in the backup, so your other computers can offer the same ones. (`sync_manifest` and `pick` in `lib.rs`)

### Latest save

Each app shows when its latest save was made and on which computer. The computer that puts a newer save in the backup writes its own name next to it. Screenshots, settings and a module's own notes don't count. (`latest_save` and `BoxEntry.saved` in `sync.rs`)

### In your cloud

Saves, settings and covers of the apps you have here sync by themselves. Apps, games and ROMs from your other computers don't: they wait in the *In your cloud* list until you choose them. (`Cloud.tsx`, `repo_comes` in `sync.rs`, `cloud_games` in `games.rs`)

Covers: the backup only holds where a cover came from. Each computer remembers which one it really has (`art_here`), and downloads it if that's not the same.

### Modules and keys on your other computers

A module only runs after you approved it. The backup remembers a fingerprint of what you approved: its code plus its permissions. A new computer with exactly the same module then asks one question for all of them. If one byte of the code or one permission differs, you get the full question again. (`module_elsewhere` in `backup.rs`)

API keys stay out of the backup, unless you switch that on. Then this computer puts its own keys in its own file, and the others take over what they miss. They never pass them on, so switching it off removes them everywhere. The GitHub key and the Google login never go along. (`take_keys`)

### Google Drive without Google's app

Google Drive can also work without such an app, because Google has none for Linux. Then OpenClient does the copying itself (`drive.rs`):

1. You sign in on Google's page in your own browser. OpenClient never sees your password. It gets a proof that it may use Drive, and keeps that in your system's keyring. (On a Steam Deck it's a file that only you can read, because Gaming Mode has no keyring.)
2. The only permission it asks for is `drive.file`: files that OpenClient made itself. Google doesn't show it anything else.
3. Before a sync it gets the lists of your other computers. After it, it sends new saves first and its own list last. So a list never mentions a save that isn't there, even if the connection drops halfway.
4. What's no longer used goes to the trash of your Drive, where Google keeps it for 30 days.

Google wants every app to have its own ID, and doesn't allow that ID in open-source code. The official builds get it from two GitHub secrets, `OPENCLIENT_GOOGLE_ID` and `OPENCLIENT_GOOGLE_SECRET`. Building OpenClient yourself? Then make a *Desktop app* ID in the Google Cloud console and set those two variables before you build. Without them, the button isn't there and everything else works.

## Which shelf something goes on

`shelf_of` in `shelves.rs` goes down a list and stops at the first answer:

1. What you chose yourself.
2. For a tile inside an app, like one Minecraft instance: what the app's side repo says about its tiles. Otherwise Games.
3. What the side repo says about the app.
4. What a list of suggested apps in any of your side repos says.
5. Came from a side repo? Then Apps.

No answer means nobody knows, and then the main page asks you. (`SortShelves` in `Shelf.tsx`)

## Which apps a sync looks at

Every computer has its own list in the backup (`devices/<computer>.json`), with all files of all apps. Together those lists are the index. One list for all computers would lose changes: two computers can write at the same moment.

After looking at an app, OpenClient remembers what the lists said about it (`print` in `sync.rs`) and the rules that decide which files count (`rules_of` in `backup.rs`). Both the same as last time? Then its folders stay closed. An app also gets a look when you played it in the last 12 hours, when a module changed a file, when something is still open (a question, or a file that hasn't arrived), once a day, and with *Scan everything*. Syncing one app, like before and after you play, always looks.

## Controller layouts through Steam

Steam ties a controller layout to an entry in its library. Start everything from OpenClient, and it all shares OpenClient's layout. Press *Controller* next to *Launch*, and an app gets its own entry (it turns on *Own controller layout* in its settings). Then Steam opens its button screen (`steam://controllerconfig/<number>`). The button is there if you have Steam and a controller. OpenClient asks Steam to add it (`steam://addnonsteamgame`, what SteamOS's own "Add to Steam" does), reads which number it got, and asks for that layout while you play (`steam://forceinputappid/<number>`, and `0` afterwards). For this it only reads Steam's files. The entry also works by itself: it starts OpenClient with `--play <app>`, which closes again when you're done. (`layouts.rs`)

On Linux, Steam adds that entry itself while it's open. Windows has no such way, so there `steam.rs` writes the entry in Steam's own list (`shortcuts.vdf`). Steam only reads that list when it starts. That's why *Add to Steam* closes Steam first, writes the list, and starts it again.

## How OpenClient updates itself

GitHub puts a build number inside the program (`OPENCLIENT_BUILD`). `updater.rs` looks for a release with a higher number, downloads the file for your system, checks its SHA-256, swaps it with the running one, and restarts. Windows won't overwrite a running program but it will rename it, so the old one becomes `.old` and is deleted at the next start.

## The changelog

`CHANGELOG.md` is in the root of the repo. The build puts its text inside the program, so *Settings > Changelog* always fits the version you have, also without internet. Each module has its own file in its side repo, which comes along when OpenClient checks for updates. (`Changelog.tsx`, `changelog.ts`, and `changelog` in `sync_manifest` in `lib.rs`)

The *Apps* subtab shows what projects write with their releases on GitHub, GitLab or a Forgejo site. OpenClient asks for that when you open an app, and remembers it for half an hour. The texts are Markdown with links, pictures and HTML; only the words are kept, so nothing in them can run or load. (`notes.rs` and `notes.ts`)

When you change something that people notice, add a line under today's date. If two branches both add lines, git keeps them all (`.gitattributes`).

## The files

| File | Job |
|---|---|
| `src-tauri/src/lib.rs` | All commands, and starting up |
| `src-tauri/src/model.rs` | The shapes of all data |
| `src-tauri/src/before.rs` | Finds apps you had before OpenClient, moves their files and uninstalls them |
| `src-tauri/src/settings.rs` | Compares two versions of a settings file, one setting at a time |
| `src-tauri/src/home.rs` | Which folder OpenClient's own files are in, and moving them |
| `src-tauri/src/db.rs` | Saving to SQLite, a database in one file |
| `src-tauri/src/repos.rs` | GitHub links, manifests, releases, comparing versions |
| `src-tauri/src/installer.rs` | Download, verify, unpack, swap, roll back |
| `src-tauri/src/steamgriddb.rs` | Artwork. `sure` decides if OpenClient has to ask which one it is |
| `src/components/WhichOne.tsx` | The window that asks that |
| `src-tauri/src/runner.rs` | Starting programs, Wine and Proton |
| `src-tauri/src/library.rs` | Storage locations, and moving apps |
| `src-tauri/src/shortcuts.rs` | Tiles that modules add |
| `src-tauri/src/collections.rs` | Which games share one cover on the main page. `src/state/shelves.ts` draws them |
| `src-tauri/src/shelves.rs` | Which shelf something goes on |
| `src-tauri/src/twins.rs` | Merges two boxes of the same app |
| `src-tauri/src/sync.rs` | Comparing and merging backups |
| `src/components/Cloud.tsx` | The *In your cloud* list |
| `src-tauri/src/cloud.rs` | Getting a cloud app |
| `src-tauri/src/backup.rs` | Connects sync to the rest |
| `src-tauri/src/drive.rs` | The backup in Google Drive, without Google's app |
| `src-tauri/src/updater.rs` | Updating OpenClient itself |
| `src-tauri/src/steam.rs` | Adds OpenClient to your Steam library |
| `src-tauri/src/start11.rs` | Puts those in a group in Start11, with pictures |
| `src-tauri/src/startmenu.rs` | Puts OpenClient and your Steam games in the Windows Start menu |
| `src-tauri/src/layouts.rs` | Adds one app to Steam, and uses its own controller layout while you play |
| `src-tauri/src/discord.rs` | Shows in Discord what you play |
| `src-tauri/src/battery.rs` | Battery percentage |
| `src-tauri/src/sounds.rs` | Menu sounds |
| `src-tauri/src/rpc.rs` | What modules may do |
| `src-tauri/src/modnet.rs` | Downloads by modules |
| `src-tauri/src/secrets.rs` | API keys |
| `src-tauri/src/gamepad.rs` | Controllers |
| `src/App.tsx` | The main screen |
| `src-tauri/src/notes.rs` | What projects write with their releases |
| `src/notes.ts` | Turns those texts into simple lines |
| `src/changelog.ts` | Reads a CHANGELOG.md |
| `src/input/` | Turns arrows, D-pad and mouse into one kind of movement |
| `src/components/` | The visible parts |
| `src/modules/` | Runs modules in a sealed frame and draws what they ask for |

## Good first changes

- **Colours:** change `--color-accent` at the top of `src/styles.css`.
- **Sort order:** add an option to `SORTS` in `src/App.tsx`, then handle it a few lines lower.
- **Sounds:** replace a file in `src-tauri/sounds`, or change the notes in `scripts/make-sounds.mjs` and run `npm run sounds`.
- **Buttons:** change a key in `KEYS` or `PAD` in `src/input/input.tsx`, and its label in `PromptBar.tsx`.

Run `npm run tauri dev` first. You'll see each change as soon as you save.

## Started from Steam

`src-tauri/src/overlay.rs`. Steam gives everything it starts a number (`SteamGameId`). If that's there, OpenClient fills the screen and moves in front of Big Picture.

On Windows, Steam draws its menu into the picture of a game. OpenClient's picture is made by other programs (the web view), where Steam doesn't look. So there's an empty, see-through window on top for Steam to draw on. It lets the mouse through, until something large is drawn on it: then Steam's menu is open, and gets the mouse and keyboard. That window is a small program of its own, which closes when a game starts. Otherwise Steam knows two places for its menu, and your buttons go to the wrong one.

`src-tauri/src/screen.rs` does the same for the games you start, on Windows. Many games open in a window. OpenClient waits for that window, takes off its title bar and edges, and makes it as big as the screen: "borderless". It also brings it in front of Big Picture. It only does this in the first 25 seconds of a window, so you can still change it yourself. The emulator or game may also have its own option for this. A side repo can name it in `data.fullscreen`, and then OpenClient adds it when you play from Steam. Per app you choose what happens in Settings > Window in Big Picture.

A game with its own entry in Steam's library isn't started by OpenClient but by Steam, on Windows, if OpenClient itself runs from Steam too (`src-tauri/src/handoff.rs`). OpenClient leaves a small file that says how to start the game, and asks Steam for that entry. The entry starts a second OpenClient without a window, which reads the file and starts the game. So Steam's menu shows the game's own name and buttons. If Steam doesn't do it within 20 seconds, OpenClient starts the game itself.

## The Windows Start menu

`src-tauri/src/startmenu.rs`. Windows makes the Start menu from the shortcuts in one folder. Steam puts links there, like `steam://rungameid/440`, but Start11 leaves those out. So OpenClient makes real shortcuts, to a tiny program (`src-tauri/starter/main.rs`) that opens such a link. That program is inside OpenClient, and every game gets its own copy, because Start looks for the picture of a tile next to the program: in `440.VisualElementsManifest.xml`. The program knows from its own name which game to start. The pictures are square covers from SteamGridDB, or else the cover or icon that Steam has. Everything for one game is in `start-menu/<number>/` in the data folder.

Start11 is another program, with no official way in. It keeps its menu in the registry, Windows' big list of settings. `src-tauri/src/start11.rs` adds a line for each tile there, and a line for its picture, and leaves all other lines alone. Start11 only reads that list when Windows' desktop (`explorer.exe`) starts. Until then it can write its old list over ours. So OpenClient remembers which desktop was running, and adds its tiles again if they're gone. After a restart, a tile that's gone is one that you took out yourself, so it stays out. Before the first change, a copy of the menu goes to `start-menu/start11-before.json`.

The list of games comes from Steam's own files: `appmanifest_<number>.acf` for what Steam installed, and `shortcuts.vdf` for what you added yourself. OpenClient can't pin things to Start: Windows leaves that to you.

## Showing friends what you play

`src-tauri/src/discord.rs`. The Discord app listens to a "pipe" on your own computer: a file that two programs use to talk. When a game is really there, OpenClient connects and says its name, when it started, and the web address of its picture on SteamGridDB. When it closes, OpenClient hangs up. So there's no connection at all while you only look around. If two things are open, the last one shows. A module can tell which game it starts inside an app, with `title` in `process.launch`.

Steam has no such pipe for games that it doesn't sell. It only shows the name of what it starts itself. So on Windows, a game with its own entry is started by Steam for this, in the same way as above (`through_steam` in `layouts.rs`).

## Starting and stopping games

After you press Launch, the button says *Starting...* and can't be pressed again. On Windows that lasts until the game has a window. Elsewhere until it stays open for 5 seconds. After a minute you can always try again. (`begin`, `begun` and `is_up` in `lib.rs`)

`family.rs` keeps track of everything that belongs to a game, because a launcher often starts the real game and then closes itself. On Linux every game gets its own word along (`OPENCLIENT_GAME`), so games in Proton are found too. *Force close* stops all of them. It never touches a browser or Steam. *Resume* is only there on Windows (`screen.rs`).
