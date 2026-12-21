// Works out which item is "the next one" when you press a direction. Pure maths, so it's easy to test.
export type Dir = "up" | "down" | "left" | "right";
export type Rect = { left: number; top: number; right: number; bottom: number };

export function pickNext(from: Rect, items: Rect[], dir: Dir): number {
  const horizontal = dir === "left" || dir === "right";
  const options = items.flatMap((r, i) => {
    // How far the item lies in the pressed direction. Negative = it's not that way.
    const ahead = { up: from.top - r.bottom, down: r.top - from.bottom, left: from.left - r.right, right: r.left - from.right }[dir];
    if (ahead < -4) return [];
    // How far it's off to the side. 0 when the two overlap, like cards in one row.
    const gap = horizontal
      ? Math.max(0, r.top - from.bottom, from.top - r.bottom)
      : Math.max(0, r.left - from.right, from.left - r.right);
    // Left and right should stay in the row instead of jumping to another one.
    if (horizontal && gap > 0) return [];
    const middle = horizontal
      ? Math.abs(r.top + r.bottom - from.top - from.bottom) / 2
      : Math.abs(r.left + r.right - from.left - from.right) / 2;
    return [{ r, i, ahead: Math.max(0, ahead), side: gap * 2 + middle * 0.2 }];
  });
  if (!options.length) return -1;
  if (horizontal) return options.reduce((a, b) => (b.ahead + b.side < a.ahead + a.side ? b : a)).i;
  // Up and down: first find the nearest row, then the item in that row that's closest sideways.
  const near = options.reduce((a, b) => (b.ahead < a.ahead ? b : a)).r;
  return options.filter((o) => o.r.top < near.bottom && o.r.bottom > near.top).reduce((a, b) => (b.side < a.side ? b : a)).i;
}
