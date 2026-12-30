import { expect, test } from "vitest";
import type { Collection, ShelfId } from "../api";
import { inside, onShelves, shelfOf, tilesOf } from "./shelves";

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

const game = (id: string, collection: string | null = null, on_shelf: ShelfId | null = "games") => ({ id, name: id, on_shelf, collection });
const group = (id: string, more: Partial<Collection> = {}): Collection => ({ id, name: id, shelf: null, cover: null, order: [], auto: false, ...more });
const tiles = (all: ReturnType<typeof game>[], groups: Collection[], byName = true, found = all) => tilesOf(found, all, groups, byName).map((t) => (t.collection ? `${t.name}(${t.boxes.map((b) => b.id)})` : t.name));

test("a series is one cover", () => {
  expect(tiles([game("Mario"), game("Red", "Phantom"), game("Blue", "Phantom"), game("Zelda")], [group("Phantom")])).toEqual(["Mario", "Phantom(Blue,Red)", "Zelda"]);
});
test("with another sorting, a collection stands where its first game would be", () => {
  expect(tiles([game("Zelda"), game("Red", "A series"), game("Mario"), game("Blue", "A series")], [group("A series")], false)).toEqual(["Zelda", "A series(Blue,Red)", "Mario"]);
});
test("a filter leaves something out, but the collection still has all its games", () => {
  const all = [game("Red", "P"), game("Blue", "P"), game("Mario")];
  expect(tiles(all, [group("P")], true, [all[0]])).toEqual(["P(Blue,Red)"]);
});
test("one game that a module put in a series stays itself, one that you put there doesn't", () => {
  expect(tiles([game("Red", "P")], [group("P", { auto: true })])).toEqual(["Red"]);
  expect(tiles([game("Red", "P")], [group("P")])).toEqual(["P(Red)"]);
});
test("a collection without games isn't there, and a game with an unknown one is loose", () => {
  expect(tiles([game("Red", "gone")], [group("Empty")])).toEqual(["Red"]);
});
test("your order goes first, and new parts come after it", () => {
  expect(inside(group("P", { order: ["Red", "old one", "Blue"] }), [game("Part 10", "P"), game("Part 2", "P"), game("Blue", "P"), game("Red", "P")]).map((b) => b.id)).toEqual(["Red", "Blue", "Part 2", "Part 10"]);
});
test("a collection stands on your shelf, or where most of its games are", () => {
  const games = [game("a", "P", "media"), game("b", "P", "media"), game("c", "P", null)];
  expect(shelfOf(group("P"), games)).toBe("media");
  expect(shelfOf(group("P", { shelf: "apps" }), games)).toBe("apps");
  expect(shelfOf(group("P"), [])).toBe("games");
});
