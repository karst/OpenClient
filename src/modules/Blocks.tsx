import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Btn, Choice, Confirm, Dialog, Row, TextField, Toggle } from "../components/ui";
import { attempt, toast, useStore } from "../state/store";
import { tell } from "./ModuleHost";
import { LongList } from "./LongList";
import type { Block, Hint, Item, Picture as Src, Shot } from "./ui";

/** Pictures we already have, so scrolling back doesn't load them again. */
const seen = new Map<string, string>();
let room = 60_000_000;

function Picture({ box, src, className, alt = "", whole }: { box: string; src: Src; className: string; alt?: string; /** Show all of it, without a background. For sprites. */ whole?: boolean }) {
  const own = src && "data" in src ? `data:image/png;base64,${src.data}` : "", key = own ? "" : box + JSON.stringify(src), ref = useRef<HTMLDivElement>(null), [found, setData] = useState(seen.get(key)), data = own || found;
  useEffect(() => {
    setData(seen.get(key));
    if (!src || !key || seen.has(key)) return;
    // Only load what you can actually see.
    const watch = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      watch.disconnect();
      api.moduleRpc(box, "image.get", src).then((d) => {
        seen.set(key, String(d));
        // The oldest go when it gets too much. A large screenshot is a few MB, so count that and not the number of pictures.
        room -= String(d).length;
        for (const [k, v] of seen) { if (room >= 0 || k === key) break; seen.delete(k); room += v.length; }
        setData(String(d));
      }, () => {});
    }, { rootMargin: "200px" });
    watch.observe(ref.current!);
    return () => watch.disconnect();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={ref} className={`shrink-0 overflow-hidden ${whole ? "" : "bg-raised"} ${className}`}>{data && <img src={data} alt={alt} className={`size-full ${whole ? "object-contain" : "object-cover"}`} />}</div>;
}

function Editor({ label, value, save, onSave }: { label: string; value: string; save: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null), changed = draft !== null && draft !== value;
  return (
    <div className="my-2 flex flex-col items-start gap-3">
      <textarea data-f className="field w-full" rows={14} aria-label={label} placeholder={label} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} />
      <Btn kind="main" disabled={save ? !(draft ?? value).trim() : !changed} onClick={() => { onSave(draft ?? value); setDraft(null); }}>{save || (changed || !value ? "Save" : "Saved")}</Btn>
    </div>
  );
}

function Numbers({ label, min, max, items, onSave }: { label: string; min: number; max: number; items: { label: string; value: number }[]; onSave: (v: string) => void }) {
  const now = items.map((x) => x.value), put = (i: number, v: string) => { const n = Math.round(Number(v)); if (v.trim() && Number.isFinite(n)) onSave(now.map((x, j) => (j === i ? Math.min(max, Math.max(min, n)) : x)).join(",")); };
  return (
    <Row title={label}>
      {items.map((x, i) => <label key={i} className="flex w-16 flex-col items-center gap-1 text-xs text-dim [&>input]:text-center">{x.label}<TextField label={`${label}: ${x.label}`} value={String(x.value)} onSave={(v) => put(i, v)} /></label>)}
    </Row>
  );
}

/** "#rrggbb" to hue (0-360), saturation and lightness (0-100), and back. */
function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l * 100];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, (d / (1 - Math.abs(2 * l - 1))) * 100, l * 100];
}
function toHex([h, s, l]: [number, number, number]) {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100), f = (n: number) => { const k = (n + h / 30) % 12; return Math.round((l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Works with a mouse and with a controller: every part has a button for less and more. */
function Colors({ label, items, onSave }: { label: string; items: string[]; onSave: (item: string, value: string) => void }) {
  const [at, setAt] = useState<number | null>(null), [now, setNow] = useState<[number, number, number]>([0, 0, 0]), hex = toHex(now);
  const parts = [["Color", 6, 360], ["Strength", 5, 100], ["Brightness", 4, 100]] as const;
  const move = (i: number, by: number) => setNow((v) => v.map((x, j) => (j !== i ? x : i === 0 ? (x + by + 360) % 360 : Math.min(100, Math.max(0, x + by)))) as typeof v);
  return (
    <div className="flex flex-wrap items-center gap-2 py-1">
      <span className="w-20 shrink-0 text-xs text-dim">{label}</span>
      {items.map((c, i) => <button key={i} data-f type="button" title={c} aria-label={`${label}, color ${i + 1}: ${c}`} className="size-8 rounded" style={{ background: c }} onClick={() => { setNow(toHsl(c)); setAt(i); }} />)}
      {at !== null && (
        <Dialog title={`${label}, color ${at + 1}`} onClose={() => setAt(null)} foot={<>
          <Btn onClick={() => setAt(null)}>Cancel</Btn>
          <Btn kind="main" onClick={() => { if (hex !== items[at]) onSave(String(at), hex); setAt(null); }}>Use this color</Btn>
        </>}>
          <div className="flex gap-1"><div className="h-14 flex-1 rounded-l" style={{ background: items[at] }} title="Before" /><div className="h-14 flex-1 rounded-r" style={{ background: hex }} title="After" /></div>
          {parts.map(([name, step, max], i) => (
            <Row key={name} title={name}>
              <Btn data-first={i === 0 || undefined} aria-label={`Less ${name.toLowerCase()}`} onClick={() => move(i, -step)}>−</Btn>
              <span className="w-12 text-center tabular-nums">{Math.round(now[i])}{max === 100 ? "%" : "°"}</span>
              <Btn aria-label={`More ${name.toLowerCase()}`} onClick={() => move(i, step)}>+</Btn>
            </Row>
          ))}
          <Row title="Code" hint="Like #3f8fcb"><TextField label="Code" value={hex} onSave={(v) => { const c = `#${v.trim().replace(/^#/, "")}`; if (/^#[0-9a-f]{6}$/i.test(c)) setNow(toHsl(c.toLowerCase())); }} /></Row>
        </Dialog>
      )}
    </div>
  );
}

function Log({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => { ref.current?.scrollTo(0, ref.current.scrollHeight); }, [text]);
  return <pre ref={ref} data-f tabIndex={0} aria-label="Log" className="scroll my-2 h-[45vh] rounded bg-[#0a0e14] p-3 text-xs whitespace-pre-wrap">{text || "Empty."}</pre>;
}

/** The module only says which key it wants. What you type goes straight to OpenClient. */
export function Secret({ box, name }: { box: string; name: string }) {
  const key = useStore().data?.boxes.find((b) => b.id === box)?.secrets?.find((s) => s.name === name);
  if (!key) return null;
  const save = (v: string) => attempt(api.setModuleKey(box, name, v).then(() => toast(v ? `${key.title} saved` : `${key.title} removed`)));
  return (
    <Row title={key.title} hint={key.saved ? "Saved. The module can use it, but not read it." : "Stored safely on this computer. The module can use it, but not read it."}>
      {key.saved ? <Btn onClick={() => save("")}>Remove key</Btn> : <TextField secret label={key.title} placeholder="Paste it here, then press Enter" value="" onSave={save} />}
    </Row>
  );
}

const Chevron = ({ up }: { up: boolean }) => (
  <svg viewBox="0 0 24 24" className={`size-5 transition-transform ${up ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
);

/** Pictures next to each other. Choose one to see it large. */
function Images({ box, items, onMore }: { box: string; items: Shot[]; onMore: (item: string, m: Shot["more"][number]) => void }) {
  const [big, setBig] = useState<string | null>(null), x = items.find((i) => i.id === big);
  return (
    <div className="my-3 grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
      {items.map((i) => (
        <div key={i.id}>
          <button data-f type="button" aria-label={i.title || "Picture"} className="block w-full rounded" onClick={() => setBig(i.id)}><Picture box={box} src={i.image} className="aspect-video w-full rounded" /></button>
          <div className="mt-1 truncate text-sm text-dim">{i.title}</div>
        </div>
      ))}
      {x && (
        <Dialog wide title={x.title} onClose={() => setBig(null)}>
          <Picture box={box} src={x.full ?? x.image} alt={x.title} whole={!!x.full} className="aspect-video w-full rounded" />
          <div className="flex flex-wrap justify-end gap-3">
            {x.more.map((m) => <Btn key={m.id} onClick={() => { setBig(null); onMore(x.id, m); }}>{m.label}</Btn>)}
            <Btn data-first onClick={() => setBig(null)}>Close</Btn>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** The explanation of a box, above or below it. It follows the box while the page scrolls, and never takes a click. */
function HintBox({ box, at, hint }: { box: string; at: HTMLElement; hint: NonNullable<Hint> }) {
  const [r, setRect] = useState(() => at.getBoundingClientRect()), [calm, setCalm] = useState(false);
  useEffect(() => {
    const follow = () => setRect(at.getBoundingClientRect());
    const wait = setTimeout(() => setCalm(true), 400); // walking past boxes doesn't load all their pictures
    follow();
    addEventListener("scroll", follow, true); addEventListener("resize", follow);
    return () => { clearTimeout(wait); removeEventListener("scroll", follow, true); removeEventListener("resize", follow); };
  }, [at]);
  const wide = 288, left = Math.min(innerWidth - wide - 8, Math.max(8, r.left + r.width / 2 - wide / 2)), above = r.top > innerHeight - r.bottom;
  return (
    <div role="tooltip" className="pointer-events-none fixed z-50 rounded bg-[#0a0e14] p-3 text-sm whitespace-pre-line shadow-2xl ring-1 ring-line" style={{ left, width: wide, ...(above ? { bottom: innerHeight - r.top + 8 } : { top: r.bottom + 8 }) }}>
      {hint.text}
      {hint.warn && <p className={`text-bad ${hint.text ? "mt-1" : ""}`}>{hint.warn}</p>}
      {calm && hint.image && <Picture box={box} src={hint.image} whole className="mt-2 aspect-video w-full" />}
    </div>
  );
}

/** Boxes with a picture. The mouse gives a box the focus too, so one way to show the explanation is enough for everything. */
function Tiles({ box, b, onPick }: { box: string; b: Extract<Block, { type: "tiles" }>; onPick: (item: string) => void }) {
  const [on, setOn] = useState<{ id: string; at: HTMLElement } | null>(null), hint = on && b.items.find((x) => x.id === on.id)?.hint;
  return (
    <div className={`my-3 grid gap-3 ${b.columns ? "" : b.wrap ? "grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]"}`} style={b.columns ? { gridTemplateColumns: `repeat(${b.columns}, minmax(0, 1fr))` } : undefined} onBlur={() => setOn(null)} onMouseLeave={() => setOn(null)}>
      {b.items.map((x, j) => (x.id
        ? <button key={x.id} data-f type="button" aria-label={[x.title, x.subtitle].filter(Boolean).join(", ")} aria-pressed={b.wrap ? x.on : undefined} aria-description={x.hint ? `${x.hint.text} ${x.hint.warn}`.trim() : undefined}
            onClick={() => onPick(x.id)} onFocus={(e) => setOn({ id: x.id, at: e.currentTarget })} onMouseEnter={(e) => { if (document.activeElement === e.currentTarget) setOn({ id: x.id, at: e.currentTarget }); }}
            className={`relative flex min-w-0 flex-col items-center rounded p-2 text-center ${b.wrap ? "gap-1.5 py-3" : ""} ${b.wrap && x.on ? "bg-accent/30" : "bg-raised"} ${x.on ? "ring-2 ring-accent" : ""}`}>
            {x.image && <Picture box={box} src={x.image} whole className="size-16" />}
            {x.badge && <span className="absolute top-1 right-2">{x.badge}</span>}
            {x.bad && <span className="absolute top-2 left-2 size-2 rounded-full bg-bad" />}
            <span className={`w-full text-sm font-semibold ${b.wrap ? "line-clamp-3" : "truncate"}`}>{x.title}</span>
            {x.subtitle && <span className="w-full truncate text-xs text-dim">{x.subtitle}</span>}
          </button>
        : <div key={j} className="min-h-28 rounded bg-raised/30" />))}
      {on && hint && <HintBox key={on.id} box={box} at={on.at} hint={hint} />}
    </div>
  );
}

/** Draws what a module asked for, in OpenClient's own style. `tile`: which tile this screen belongs to. */
export function Blocks({ box, tile, blocks }: { box: string; tile?: string; blocks: Block[] }) {
  const [sure, setSure] = useState<{ text: string; label: string; go: () => void } | null>(null);
  const act = (action: string, extra?: object) => tell(box, "action", { id: action, tile, ...extra });
  const press = (b: { label: string; confirm: string }, go: () => void) => (b.confirm ? setSure({ text: b.confirm, label: b.label, go }) : go());
  const times = new Map<string, number>();
  return (
    <>
      {blocks.map((b, i) => {
        // Keys that stay the same when other lines appear above. Otherwise React makes a new button, and you lose your place.
        const name = b.type === "drawer" ? `drawer:${b.id}:${b.item}` : "id" in b ? `${b.type}:${b.id}` : `${b.type}${i}`, before = times.get(name) ?? 0;
        // The same button twice on one screen? Then they still need different keys, or React leaves old ones behind.
        times.set(name, before + 1);
        const id = before ? `${name}#${before}` : name;
        switch (b.type) {
          case "heading": return <h3 key={i} className="mt-4 text-lg font-bold">{b.text}</h3>;
          case "text": return <p key={i} className="py-1 whitespace-pre-wrap text-dim">{b.text}</p>;
          case "button": return <Btn key={id} kind={b.main ? "main" : ""} className="my-2 mr-2" onClick={() => press(b, () => act(b.id))}>{b.label}</Btn>;
          case "toggle": return <Row key={id} title={b.label}><Toggle label={b.label} on={b.value} onChange={(value) => act(b.id, { value })} /></Row>;
          case "drawer": return (
            <button key={id} data-f type="button" aria-expanded={b.open} onClick={() => act(b.id, { item: b.item, open: !b.open })} className={`mt-3 flex items-center gap-3 rounded bg-raised px-4 text-left ${b.inside ? "ml-6 w-[calc(100%-1.5rem)] py-2" : "w-full py-3 text-lg"}`}>
              <span className="min-w-0 flex-1 truncate font-bold">{b.label}</span>
              {b.note && <span className="text-sm text-dim">{b.note}</span>}
              <Chevron up={b.open} />
            </button>
          );
          case "progress": return <div key={i} className="py-2">{b.label}<div className="mt-1 h-1.5 rounded bg-line"><div className="h-full rounded bg-accent" style={{ width: `${b.value * 100}%` }} /></div></div>;
          case "input": return <Row key={id} title={b.label}><TextField label={b.label} value={b.value} onSave={(value) => act(b.id, { value })} /></Row>;
          case "select": return <Row key={id} title={b.label}><Choice title={b.label} value={b.value} options={b.options.map((o) => ({ id: o.id, name: o.title }))} onPick={(value) => act(b.id, { value })} /></Row>;
          case "editor": return <Editor key={id} label={b.label} value={b.value} save={b.save} onSave={(value) => act(b.id, { value })} />;
          case "tiles": return <Tiles key={id} box={box} b={b} onPick={(item) => act(b.id, { item })} />;
          case "numbers": return <Numbers key={id} label={b.label} min={b.min} max={b.max} items={b.items} onSave={(value) => act(b.id, { value })} />;
          case "tabs": return (
            <div key={id} role="tablist" className="my-2 flex flex-wrap gap-1">
              {b.options.map((o) => <button key={o.id} data-f type="button" role="tab" aria-selected={o.id === b.value} onClick={() => act(b.id, { value: o.id })} className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${o.id === b.value ? "bg-ink text-bg" : "text-dim focus:text-ink"}`}>{o.title}</button>)}
            </div>
          );
          case "colors": return <Colors key={id} label={b.label} items={b.items} onSave={(item, value) => act(b.id, { item, value })} />;
          case "log": return <Log key={id} text={b.text} />;
          case "secret": return <Secret key={id} box={box} name={b.id} />;
          case "images": return <Images key={id} box={box} items={b.items} onMore={(item, m) => press(m, () => act(b.id, { item, action: m.id }))} />;
          case "list": {
            const long = b.total !== null, row = (x: Item) => (
            <div className={`border-b border-line ${long ? "" : "last:border-0"}`}>
              <div className="flex items-center gap-4">
                {x.image && <Picture box={box} src={x.image} className={x.open === null ? "size-12 rounded" : "h-14 w-20 rounded"} />}
                <div className="min-w-0 flex-1 [&>div]:border-0">
                  <Row title={x.title} hint={x.subtitle}>
                    {x.action && <Btn onClick={() => act(b.id, { item: x.id })}>{x.action}</Btn>}
                    {x.more.map((m) => <Btn key={m.id} onClick={() => press(m, () => act(b.id, { item: x.id, action: m.id }))}>{m.label}</Btn>)}
                    {x.on !== null && <span className="flex items-center gap-2 text-sm text-dim">{x.onLabel}<Toggle label={`${x.onLabel || "On"}: ${x.title}`} on={x.on} onChange={(value) => act(b.id, { item: x.id, value })} /></span>}
                    {x.open !== null && <Btn aria-label={`Details: ${x.title}`} aria-expanded={x.open} onClick={() => act(b.id, { item: x.id, open: !x.open })}><Chevron up={x.open} /></Btn>}
                  </Row>
                </div>
              </div>
              {x.open && (
                <div className="pb-3">
                  {x.details.text && <p className="whitespace-pre-wrap text-dim">{x.details.text}</p>}
                  {x.details.images.length > 0 && <Images box={box} items={x.details.images} onMore={(_, m) => press(m, () => act(b.id, { item: x.id, action: m.id }))} />}
                </div>
              )}
            </div>
            );
            return long ? <LongList key={id} total={b.total!} from={b.from} items={b.items} what={b.what} row={row} onNear={(from, to) => act(b.id, { near: { from, to } })} />
              : b.items.map((x, j) => <Fragment key={`${id}-${x.id}-${j}`}>{row(x)}</Fragment>);
          }
        }
      })}
      {sure && <Confirm title={`${sure.label}?`} yes={sure.label} onClose={() => setSure(null)} onYes={sure.go}><p>{sure.text}</p></Confirm>}
    </>
  );
}
