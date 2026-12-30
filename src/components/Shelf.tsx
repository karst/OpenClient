// The shelves on the main page, and the ways to choose one.
import { useEffect, useRef, useState } from "react";
import { api, origin, type Box, type ShelfId } from "../api";
import { SHELVES, type Tile } from "../state/shelves";
import { attempt } from "../state/store";
import { BoxCard } from "./BoxCard";
import { CollectionCard } from "./Collection";
import { Btn, Dialog, Row } from "./ui";

/** One row of covers that scrolls sideways. `first` is the box that gets the focus when you come back here. */
export function Shelf({ title, tiles, first, onFocus, onOpen }: { title: string; tiles: Tile<Box>[]; first?: string; onFocus: (id: string) => void; onOpen: (id: string) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const look = () => {
    const e = row.current!, left = e.scrollLeft > 4, right = e.scrollLeft + e.clientWidth < e.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useEffect(() => {
    look();
    const watch = new ResizeObserver(look);
    watch.observe(row.current!);
    return () => watch.disconnect();
  }, [tiles.length]);
  // Only for the mouse, so no data-f: with a controller or arrows the row scrolls along by itself.
  const arrow = (to: -1 | 1, on: boolean) => (
    <button type="button" tabIndex={-1} aria-label={to < 0 ? `Scroll ${title} back` : `Scroll ${title} further`} disabled={!on} onMouseDown={(e) => e.preventDefault()}
      onClick={() => row.current!.scrollBy({ left: to * row.current!.clientWidth * 0.8, behavior: "smooth" })}
      className="grid size-8 place-items-center rounded-full text-2xl leading-none text-dim hover:bg-raised hover:text-ink disabled:opacity-25">{to < 0 ? "‹" : "›"}</button>
  );
  return (
    <section aria-label={title} className="mb-6">
      <div className="flex h-8 items-center gap-2 px-8">
        <h2 className="text-lg font-bold">{title}</h2><span className="text-sm font-semibold text-dim">{tiles.reduce((n, t) => n + t.boxes.length, 0)}</span>
        {(more.left || more.right) && <span className="ml-auto flex">{arrow(-1, more.left)}{arrow(1, more.right)}</span>}
      </div>
      <div ref={row} onScroll={look} className="shelf">
        {tiles.map((t) => {
          const p = { first: t.id === first, onFocus: () => onFocus(t.id), onOpen: () => onOpen(t.id) };
          return t.collection ? <CollectionCard key={t.id} collection={t.collection} boxes={t.boxes} {...p} /> : <BoxCard key={t.id} box={t.boxes[0]} {...p} />;
        })}
      </div>
      <div className="ledge" />
    </section>
  );
}

export function PickShelf({ value, onPick, label }: { value: ShelfId | null; onPick: (s: ShelfId) => void; label?: string }) {
  return (
    <span role="group" aria-label={label ?? "Shelf"} className="flex flex-wrap gap-1">
      {SHELVES.map((s) => (
        <button key={s.id} data-f type="button" aria-pressed={s.id === value} onClick={() => onPick(s.id)}
          className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${s.id === value ? "bg-ink text-bg" : "bg-raised text-dim focus:text-ink"}`}>{s.one}</button>
      ))}
    </span>
  );
}

/** For repos that you added yourself and that no side repo knows. */
export function SortShelves({ boxes, onClose }: { boxes: Box[]; onClose: () => void }) {
  const [picked, setPicked] = useState<Record<string, ShelfId>>({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await attempt(Promise.all(boxes.map((b) => api.edit(b.id, { shelf: picked[b.id] ?? "games" }))));
    setBusy(false);
  };
  return (
    <Dialog wide title="Which shelf do these belong on?" onClose={onClose} foot={<>
      <Btn onClick={onClose}>Ask me later</Btn>
      <Btn kind="main" disabled={busy} onClick={save}>Done</Btn>
    </>}>
      <p className="text-dim">Your main page has shelves now. You added {boxes.length === 1 ? "this one" : "these"} yourself, so OpenClient doesn't know what {boxes.length === 1 ? "it is" : "they are"}. You can always change it in the settings of a tile.</p>
      <div>{boxes.map((b) => <Row key={b.id} title={b.name} hint={origin(b)}><PickShelf label={`Shelf for ${b.name}`} value={picked[b.id] ?? "games"} onPick={(s) => setPicked((p) => ({ ...p, [b.id]: s }))} /></Row>)}</div>
    </Dialog>
  );
}
