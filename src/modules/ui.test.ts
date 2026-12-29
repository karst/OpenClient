import { expect, test } from "vitest";
import { backFrom, cleanUi, fields } from "./ui";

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
test("only real colors, and only base64 for pictures that a module made", () => {
  const image = (data: unknown) => ({ id: "x", title: "", image: { data } });
  const [c, i] = cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "colors", id: "c", label: "A", items: ["#AABBCC", "url(x)", 3] }, { type: "images", id: "i", items: [image("AAE="), image("x\" onerror=")] }] }] }).tabs[0].blocks;
  expect(c).toEqual({ type: "colors", id: "c", label: "A", items: ["#aabbcc", "#000000", "#000000"] });
  if (i.type !== "images") throw new Error("no images");
  expect(i.items.map((x) => x.image)).toEqual([{ data: "AAE=" }, null]);
});
test("tabs inside a tab", () => {
  const [t] = cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "tabs", id: "x", value: "a", options: [{ id: "a", title: "A" }, 3] }, { type: "tabs" }] }] }).tabs[0].blocks;
  expect(t).toEqual({ type: "tabs", id: "x", value: "a", options: [{ id: "a", title: "A" }] });
});
test("a long list says how many lines there are", () => {
  const list = (x: object) => cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "list", id: "l", items: [], ...x }] }] }).tabs[0].blocks[0];
  expect(list({})).toMatchObject({ total: null, from: 0 });
  expect(list({ total: 9000, from: 40, what: "a" })).toMatchObject({ total: 9000, from: 40, what: "a" });
  expect(list({ total: "9", from: -1 })).toMatchObject({ total: null, from: 0 });
});
test("survives nonsense", () => {
  for (const x of [null, 1, "x", [], { tabs: "x", actions: {} }]) expect(cleanUi(x)).toEqual({ badge: "", title: "", actions: [], tabs: [], tiles: {} });
});
test("reads a settings schema", () => {
  expect(fields({ properties: { a: { type: "integer", default: 3 }, b: { type: "object" } } }).map((f) => [f.key, f.type, f.fallback])).toEqual([["a", "number", 3]]);
  expect(fields(null)).toEqual([]);
});

test("B presses the back button that you see, and otherwise the one on the first tab", () => {
  const back = (id: string) => ({ type: "button", id, label: "Back", back: true }), other = { type: "button", id: "x", label: "X" };
  const { tabs } = cleanUi({ tabs: [{ id: "info", title: "Info", blocks: [back("home")] }, { id: "mods", title: "Mods", blocks: [other, back("close")] }, { id: "logs", title: "Logs", blocks: [other] }] });
  expect(backFrom(tabs, "m:mods", true)).toEqual({ id: "close", tab: "m:mods" });
  expect(backFrom(tabs, "m:logs", true)).toEqual({ id: "home", tab: "m:info" }); // one instance is open: go back to all of them
  expect(backFrom(tabs, "m:logs", false)).toBeNull(); // close the window
  expect(backFrom(tabs, "settings", false)).toBeNull();
  expect(backFrom([], "overview", true)).toBeNull();
});

test("boxes can have an explanation", () => {
  const image = { url: "https://a.b/i.png" };
  const [t] = cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "tiles", id: "x", wrap: true, items: [{ id: "a", title: "A", on: true, hint: { text: "Hi", warn: "Not with B", image } }, { id: "b", hint: {} }, { id: "c", hint: "x" }] }] }] }).tabs[0].blocks;
  if (t.type !== "tiles") throw new Error("no tiles");
  expect(t.wrap).toBe(true);
  expect(t.items.map((x) => x.hint)).toEqual([{ text: "Hi", warn: "Not with B", image }, null, null]);
});

test("drawers", () => {
  const { blocks } = cleanUi({ tabs: [{ id: "t", title: "T", blocks: [{ type: "drawer", id: "d", item: "a", label: "A", note: 3, open: true }, { type: "drawer", id: "d", open: "yes", inside: true }, { type: "drawer" }] }] }).tabs[0];
  expect(blocks).toEqual([{ type: "drawer", id: "d", item: "a", label: "A", note: "3", open: true, inside: false }, { type: "drawer", id: "d", item: "", label: "", note: "", open: false, inside: true }]);
});
