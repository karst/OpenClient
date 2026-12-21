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
2. `lib.rs`, `install`: marks the box as busy and asks GitHub for the newest release (`repos.rs`).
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

If anything fails while preparing, `current/` was never touched. If a new version closes with an error within 20 seconds, OpenClient offers to go back.
Your files are recognised by comparing the folder with the list of files that the release contained (`current.files.json`). Saves inside the app's folder are copied along, so an app with many gigabytes of them takes longer to update.

## The files

| File | Job |
|---|---|
| `src-tauri/src/lib.rs` | All commands, and starting up |
| `src-tauri/src/model.rs` | The shapes of all data |
| `src-tauri/src/db.rs` | Saving to SQLite, a database in one file |
| `src-tauri/src/repos.rs` | GitHub links, manifests, releases, comparing versions |
| `src-tauri/src/installer.rs` | Download, verify, unpack, swap, roll back |
| `src-tauri/src/steamgriddb.rs` | Artwork |
| `src-tauri/src/runner.rs` | Starting programs, Wine and Proton |
| `src-tauri/src/rpc.rs` | What modules may do |
| `src-tauri/src/secrets.rs` | API keys |
| `src-tauri/src/gamepad.rs` | Controllers |
| `src/App.tsx` | The main screen |
| `src/input/` | Turns arrows, D-pad and mouse into one kind of movement |
| `src/components/` | The visible parts |
| `src/modules/` | Runs modules in a sealed frame and draws what they ask for |

## Good first changes

- **Colours:** change `--color-accent` at the top of `src/styles.css`.
- **Sort order:** add an option to `SORTS` in `src/App.tsx`, then handle it a few lines lower.
- **Buttons:** change a key in `KEYS` or `PAD` in `src/input/input.tsx`, and its label in `PromptBar.tsx`.

Run `npm run tauri dev` first. You'll see each change as soon as you save.
