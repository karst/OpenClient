// The shelves on the main page, from top to bottom. What belongs where is decided in src-tauri/src/shelves.rs.
import type { Box, Collection, ShelfId } from "../api";

/** `one` is what you call a single thing on it. */
export const SHELVES: { id: ShelfId; title: string; one: string }[] = [
  { id: "games", title: "Games", one: "Game" },
  { id: "media", title: "Media", one: "Media or browser" },
  { id: "apps", title: "Apps", one: "App" },
];

/** Puts boxes on their shelves, in the order they came in. Empty shelves are left out. */
export const onShelves = <B extends Pick<Box, "on_shelf">>(boxes: B[]) =>
  SHELVES.map((s) => ({ ...s, boxes: boxes.filter((b) => (b.on_shelf ?? "games") === s.id) })).filter((s) => s.boxes.length);

type Game = Pick<Box, "id" | "name" | "on_shelf" | "collection">;
/** One cover on a shelf: a single game, or a collection with all games in it. */
export type Tile<B> = { id: string; name: string; on_shelf: ShelfId | null; collection?: Collection; boxes: B[] };

/** The games in a collection: first the order you chose, then the rest by name. */
export function inside<B extends Game>(c: Collection, all: B[]): B[] {
  const place = (b: B) => { const i = c.order.indexOf(b.id); return i < 0 ? Infinity : i; };
  return all.filter((b) => b.collection === c.id).sort((a, b) => {
    const [x, y] = [place(a), place(b)];
    return x === y ? a.name.localeCompare(b.name, undefined, { numeric: true }) : x - y;
  });
}

/** The shelf you chose for it, or else the one where most of its games are. */
export function shelfOf<B extends Game>(c: Collection, games: B[]): ShelfId {
  const count = (s: ShelfId) => games.filter((b) => (b.on_shelf ?? "games") === s).length;
  return c.shelf ?? SHELVES.reduce((a, b) => (count(b.id) > count(a.id) ? b : a)).id;
}

/** Puts games together in their collection. `found` is what the filter leaves, in the order of the page: a collection
 *  stands where its first game would be, or where its own name belongs. */
export function tilesOf<B extends Game>(found: B[], all: B[], collections: Collection[], byName: boolean): Tile<B>[] {
  const out = new Map<string, Tile<B>>();
  for (const b of found) {
    const c = collections.find((c) => c.id === b.collection), games = c && inside(c, all);
    // A module that has only one part of a series here: then the game itself says more.
    if (!c || !games || (c.auto && games.length < 2)) out.set(b.id, { id: b.id, name: b.name, on_shelf: b.on_shelf, boxes: [b] });
    else if (!out.has(c.id)) out.set(c.id, { id: c.id, name: c.name, on_shelf: shelfOf(c, games), collection: c, boxes: games });
  }
  const list = [...out.values()];
  return byName ? list.sort((a, b) => a.name.localeCompare(b.name)) : list;
}
