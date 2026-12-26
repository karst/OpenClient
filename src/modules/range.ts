// The sums behind a very long list. Only the lines close to your screen exist; the rest is empty space of the right height.

/** `line`: how high most lines are. `other`: the lines with another height, like the ones you opened. */
export type Heights = { line: number; other: Map<number, number> };

/** How far line `i` is from the top of the list. */
export function topOf(h: Heights, i: number) {
  let y = i * h.line;
  for (const [j, x] of h.other) if (j < i) y += x - h.line;
  return y;
}
/** Which line is at this height. */
export function lineAt(h: Heights, y: number, total: number) {
  let from = 0, to = total;
  while (from < to) { const mid = (from + to) >> 1; if (topOf(h, mid + 1) <= y) from = mid + 1; else to = mid; }
  return from;
}
/** The lines to draw: what you see, and one full screen above and below that. `top`: how far you scrolled into the list. */
export function around(h: Heights, top: number, page: number, total: number): [from: number, to: number] {
  const step = 4; // not for every single line that you scroll past
  const from = Math.floor(lineAt(h, top - page, total) / step) * step, to = Math.ceil((lineAt(h, top + 2 * page, total) + 1) / step) * step;
  return [Math.min(Math.max(0, from), Math.max(0, total - 1)), Math.min(total, Math.max(0, to))];
}
