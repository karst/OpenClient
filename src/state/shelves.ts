// The shelves on the main page, from top to bottom. What belongs where is decided in src-tauri/src/shelves.rs.
import type { Box, ShelfId } from "../api";

/** `one` is what you call a single thing on it. */
export const SHELVES: { id: ShelfId; title: string; one: string }[] = [
  { id: "games", title: "Games", one: "Game" },
  { id: "media", title: "Media", one: "Media or browser" },
  { id: "apps", title: "Apps", one: "App" },
];

/** Puts boxes on their shelves, in the order they came in. Empty shelves are left out. */
export const onShelves = <B extends Pick<Box, "on_shelf">>(boxes: B[]) =>
  SHELVES.map((s) => ({ ...s, boxes: boxes.filter((b) => (b.on_shelf ?? "games") === s.id) })).filter((s) => s.boxes.length);
