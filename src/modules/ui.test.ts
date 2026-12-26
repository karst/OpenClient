import { expect, test } from "vitest";
import { cleanUi, fields } from "./ui";

test("keeps known blocks and drops the rest", () => {
  const ui = cleanUi({ badge: 5, tabs: [{ id: "a", title: "A", blocks: [{ type: "text", text: "hi" }, { type: "html", text: "<img>" }, null, { type: "button" }] }, { title: "no id" }] });
  expect(ui.badge).toBe("5");
  expect(ui.tabs).toEqual([{ id: "a", title: "A", blocks: [{ type: "text", text: "hi" }] }]);
});
test("a chevron only when the module asks for one", () => {
  const items = [{ id: "a", title: "A" }, { id: "b", title: "B", open: true, details: { text: "Hi", images: [{ id: "1", image: { url: "https://a.b/s.png" }, full: { url: "https://a.b/l.png" } }, "x"] } }, { id: "c", open: "yes", details: 3 }];
  const [b] = cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "list", id: "l", items }] }] }).tabs[0].blocks;
  if (b.type !== "list") throw new Error("no list");
  expect(b.items.map((x) => x.open)).toEqual([null, true, null]);
  expect(b.items[1].details).toEqual({ text: "Hi", images: [{ id: "1", title: "", image: { url: "https://a.b/s.png" }, full: { url: "https://a.b/l.png" }, more: [] }] });
  expect(b.items[2].details).toEqual({ text: "", images: [] });
});
test("survives nonsense", () => {
  for (const x of [null, 1, "x", [], { tabs: "x", actions: {} }]) expect(cleanUi(x)).toEqual({ badge: "", title: "", actions: [], tabs: [], tiles: {} });
});
test("reads a settings schema", () => {
  expect(fields({ properties: { a: { type: "integer", default: 3 }, b: { type: "object" } } }).map((f) => [f.key, f.type, f.fallback])).toEqual([["a", "number", 3]]);
  expect(fields(null)).toEqual([]);
});
