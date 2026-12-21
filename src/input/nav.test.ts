import { expect, test } from "vitest";
import { pickNext, type Rect } from "./nav";

const at = (x: number, y: number, w = 100, h = 150): Rect => ({ left: x, top: y, right: x + w, bottom: y + h });
// Two rows of three cards, where the second row only has two; and a wide bar on top.
const items = [at(0, 100), at(120, 100), at(240, 100), at(0, 270), at(120, 270), at(0, 0, 400, 40), at(420, 0, 40, 40)];
const go = (i: number, d: "up" | "down" | "left" | "right") => pickNext(items[i], items.map((r, j) => (j === i ? at(1e6, 1e6) : r)), d);

test("moves through a grid", () => {
  expect(go(0, "right")).toBe(1);
  expect(go(1, "left")).toBe(0);
  expect(go(1, "down")).toBe(4);
  expect(go(4, "up")).toBe(1);
});
test("goes to the closest card when the row below is shorter", () => expect(go(2, "down")).toBe(4));
test("reaches the top bar, and the gear beside it", () => {
  expect(go(0, "up")).toBe(5);
  expect(go(5, "right")).toBe(6);
});
test("doesn't skip a row whose only button is far to the right", () => {
  const tab = at(0, 0, 80, 30), play = at(900, 70, 60, 30), refresh = at(0, 130, 80, 30);
  expect(pickNext(tab, [play, refresh], "down")).toBe(0);
});
