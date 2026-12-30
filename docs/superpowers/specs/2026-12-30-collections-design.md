# Collections on the main page

Approved by Karst on 30 December 2026.

**Why:** a series, like the Phantom Mansion games, takes up a whole shelf with one cover per part.

**What:** one cover for the whole series. Choose it, and you see the games in it.

- The cover is made of the first four games. You can also choose one from SteamGridDB, or your own picture.
- A game is in one collection at most, and then it's not loose on the shelf anymore.
- A module can group its own series with `collection` in `library.pin` (asked by Karst: automatic and by hand).
  Your own choice always wins, also after you removed a collection that a module made.
- By hand: *Collection* in the settings of a game. *Edit* in a collection changes its name, shelf, cover, games and order.
- Search, *Updates* and *Favorites* show the games themselves, so nothing gets hidden.
- Removing a collection only puts the games back on the shelf.
- An automatic collection with one game shows just that game.
- Collections go to your other computers.

**Approaches**
- A list of its own, next to the apps (chosen): `src-tauri/src/collections.rs`. An older OpenClient on another computer
  ignores it, and can't damage it.
- A collection as a kind of app: artwork and sync for free, but everything that goes through all apps (updates, Steam,
  Discord, backup) would have to skip it.
- A setting per app: an older OpenClient that syncs would take it away again.

**Not now:** collections in collections, and collections that fill themselves by rules.

## Plan

1. `collections.rs`: who is in what (`shown`), adding, moving, changing and removing, with tests. Commands and `get_state`.
2. Sync: `collections` in `DeviceFile`, covers, and a tile's `collection`. Test: two computers, and a file without collections.
3. `library.pin` takes `collection`; `collections: true` in `system.info`; docs.
4. `state/shelves.ts`: groups games into tiles, with tests. `Collection.tsx`: the cover, the open collection, *Edit* and the order.
5. Try it in the real app on Linux: keyboard, sync, a restart. Changelog, push, check the build.

**Watch out for:** a game that goes away and comes back, a renamed collection next to a new one with its old name, a
game that merges with its module (`twins.rs`), an id from the backup that isn't a safe folder name, and the focus after
the last game leaves an open collection.
