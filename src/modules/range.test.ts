import { expect, test } from "vitest";
import { around, lineAt, topOf, type Heights } from "./range";

const h = (other: [number, number][] = []): Heights => ({ line: 70, other: new Map(other) });
test("one screen extra on both sides", () => {
  // A 4K screen is 2160 high: 31 lines on screen, and as many above and below.
  const [from, to] = around(h(), 70 * 1000, 2160, 5000);
  expect(from).toBeLessThanOrEqual(970); expect(from).toBeGreaterThan(960);
  expect(to).toBeGreaterThanOrEqual(1062); expect(to).toBeLessThan(1070);
});
test("at the ends, and with nothing", () => {
  expect(around(h(), 0, 700, 5000)[0]).toBe(0);
  expect(around(h(), 70 * 5000 - 700, 700, 5000)[1]).toBe(5000);
  expect(around(h(), 0, 700, 3)).toEqual([0, 3]);
  expect(around(h(), 0, 700, 0)).toEqual([0, 0]);
  expect(around(h(), -5000, 700, 5000)).toEqual([0, 4]); // the list is still far below your screen
});
test("lines that you opened are higher", () => {
  const x = h([[2, 500]]);
  expect(topOf(x, 2)).toBe(140); expect(topOf(x, 3)).toBe(640);
  expect(lineAt(x, 600, 100)).toBe(2); expect(lineAt(x, 640, 100)).toBe(3);
});
