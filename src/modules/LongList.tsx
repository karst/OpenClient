// A list with any number of lines, without pages. The module only has to give the lines close to your screen:
// we tell it which ones, it loads them, and forgets the ones that you scrolled far away from.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Item } from "./ui";
import { around, topOf, type Heights } from "./range";

export function LongList({ total, from, items, what, row, onNear }: {
  total: number; /** The number of the first line in `items`. */ from: number; items: Item[];
  /** Changes when it's a different list, like after a search. */ what: string; row: (x: Item) => ReactNode; onNear: (from: number, to: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null), heights = useRef<{ what: string; h: Heights }>({ what, h: { line: 70, other: new Map() } });
  if (heights.current.what !== what) heights.current = { what, h: { line: heights.current.h.line, other: new Map() } };
  const { h } = heights.current;
  const [span, setSpan] = useState<[number, number]>([0, Math.min(total, 24)]), [, again] = useState(0);
  const a = Math.min(span[0], Math.max(0, total - 1)), z = Math.min(span[1], total);

  // Look again after scrolling, and when the window gets another size.
  const look = useRef(() => {});
  look.current = () => {
    const me = ref.current, view = me?.closest<HTMLElement>(".scroll");
    if (!me || !view || !view.clientHeight) return;
    const [f, t] = around(heights.current.h, view.getBoundingClientRect().top - me.getBoundingClientRect().top, view.clientHeight, total);
    setSpan((s) => (s[0] === f && s[1] === t ? s : [f, t]));
  };
  useLayoutEffect(() => {
    const view = ref.current!.closest<HTMLElement>(".scroll");
    if (!view) return;
    let waiting = 0;
    const soon = () => { waiting ||= requestAnimationFrame(() => { waiting = 0; look.current(); }); };
    const size = new ResizeObserver(soon);
    view.addEventListener("scroll", soon, { passive: true });
    size.observe(view);
    return () => { cancelAnimationFrame(waiting); view.removeEventListener("scroll", soon); size.disconnect(); };
  }, []);
  useLayoutEffect(() => look.current(), [what, total]);

  // Lines can be higher than usual: you opened one, or the window is narrow.
  useLayoutEffect(() => {
    const measure = () => {
      let changed = false;
      for (const e of ref.current?.querySelectorAll<HTMLElement>(":scope > div > [data-line]") ?? []) {
        const i = Number(e.dataset.line), y = e.offsetHeight;
        if (!y || Math.abs((h.other.get(i) ?? h.line) - y) < 1) continue;
        if (!h.other.size && i === a) h.line = y; else if (Math.abs(y - h.line) < 1) h.other.delete(i); else h.other.set(i, y);
        changed = true;
      }
      if (changed) { again((n) => n + 1); look.current(); }
    };
    measure();
    const size = new ResizeObserver(measure);
    for (const e of ref.current?.querySelectorAll(":scope > div > [data-line]") ?? []) size.observe(e);
    return () => size.disconnect();
  });

  // At most 25 times a second, and always the newest place. So the module doesn't load lines that are already gone again.
  const near = useRef(() => {}), timer = useRef(0);
  near.current = () => onNear(a, z);
  useLayoutEffect(() => { timer.current ||= window.setTimeout(() => { timer.current = 0; near.current(); }, 40); }, [a, z, what, total]);
  useLayoutEffect(() => () => { clearTimeout(timer.current); timer.current = 0; }, []);

  return (
    <div ref={ref} data-long={total} style={{ height: topOf(h, total), overflowAnchor: "none" }}>
      <div style={{ transform: `translateY(${topOf(h, a)}px)` }}>
        {Array.from({ length: Math.max(0, z - a) }, (_, k) => {
          const i = a + k, x = items[i - from];
          return x ? <div key={x.id} data-line={i}>{row(x)}</div>
            : <div key={`empty${i}`} aria-hidden style={{ height: h.other.get(i) ?? h.line }} className="flex items-center gap-4 border-b border-line"><div className="h-14 w-20 rounded bg-raised/60" /><div className="h-4 w-48 rounded bg-raised/60" /></div>;
        })}
      </div>
    </div>
  );
}
