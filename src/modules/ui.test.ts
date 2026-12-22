import { expect, test } from "vitest";
import { cleanUi, fields } from "./ui";

test("keeps known blocks and drops the rest", () => {
  const ui = cleanUi({ badge: 5, tabs: [{ id: "a", title: "A", blocks: [{ type: "text", text: "hi" }, { type: "html", text: "<img>" }, null, { type: "button" }] }, { title: "no id" }] });
  expect(ui.badge).toBe("5");
  expect(ui.tabs).toEqual([{ id: "a", title: "A", blocks: [{ type: "text", text: "hi" }] }]);
});
test("survives nonsense", () => {
  for (const x of [null, 1, "x", [], { tabs: "x", actions: {} }]) expect(cleanUi(x)).toEqual({ badge: "", title: "", actions: [], tabs: [], tiles: {} });
});
test("reads a settings schema", () => {
  expect(fields({ properties: { a: { type: "integer", default: 3 }, b: { type: "object" } } }).map((f) => [f.key, f.type, f.fallback])).toEqual([["a", "number", 3]]);
  expect(fields(null)).toEqual([]);
});
