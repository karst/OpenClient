import { expect, test } from "vitest";
import type { ShelfId } from "../api";
import { onShelves } from "./shelves";

const box = (id: string, on_shelf: ShelfId | null) => ({ id, on_shelf });
const look = (...boxes: ReturnType<typeof box>[]) => onShelves(boxes).map((s) => `${s.title}: ${s.boxes.map((b) => b.id)}`);

test("shelves have a fixed order, and keep the order of what's on them", () => {
  expect(look(box("dolphin", "apps"), box("zelda", "games"), box("jellyfin", "media"), box("kart", "games"))).toEqual(["Games: zelda,kart", "Media: jellyfin", "Apps: dolphin"]);
});
test("empty shelves aren't there", () => {
  expect(look(box("dolphin", "apps"))).toEqual(["Apps: dolphin"]);
  expect(look()).toEqual([]);
});
test("nothing disappears while we don't know its shelf yet", () => {
  expect(look(box("new", null))).toEqual(["Games: new"]);
});
