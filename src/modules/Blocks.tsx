import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Btn, Choice, Confirm, Dialog, Row, TextField, Toggle } from "../components/ui";
import { attempt, toast, useStore } from "../state/store";
import { tell } from "./ModuleHost";
import type { Block, Picture as Src } from "./ui";

/** Pictures we already have, so scrolling back doesn't load them again. */
const seen = new Map<string, string>();

function Picture({ box, src, className, alt = "", whole }: { box: string; src: Src; className: string; alt?: string; /** Show all of it, without a background. For sprites. */ whole?: boolean }) {
  const key = box + JSON.stringify(src), ref = useRef<HTMLDivElement>(null), [data, setData] = useState(seen.get(key));
  useEffect(() => {
    setData(seen.get(key));
    if (!src || seen.has(key)) return;
    // Only load what you can actually see.
    const watch = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      watch.disconnect();
      api.moduleRpc(box, "image.get", src).then((d) => {
        if (seen.size > 200) seen.delete(seen.keys().next().value!);
        seen.set(key, String(d));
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

/** Draws what a module asked for, in OpenClient's own style. `tile`: which tile this screen belongs to. */
export function Blocks({ box, tile, blocks }: { box: string; tile?: string; blocks: Block[] }) {
  const [sure, setSure] = useState<{ text: string; label: string; go: () => void } | null>(null), [big, setBig] = useState<string | null>(null);
  const act = (action: string, extra?: object) => tell(box, "action", { id: action, tile, ...extra });
  const press = (b: { label: string; confirm: string }, go: () => void) => (b.confirm ? setSure({ text: b.confirm, label: b.label, go }) : go());
  const times = new Map<string, number>();
  return (
    <>
      {blocks.map((b, i) => {
        // Keys that stay the same when other lines appear above. Otherwise React makes a new button, and you lose your place.
        const name = "id" in b ? `${b.type}:${b.id}` : `${b.type}${i}`, before = times.get(name) ?? 0;
        // The same button twice on one screen? Then they still need different keys, or React leaves old ones behind.
        times.set(name, before + 1);
        const id = before ? `${name}#${before}` : name;
        switch (b.type) {
          case "heading": return <h3 key={i} className="mt-4 text-lg font-bold">{b.text}</h3>;
          case "text": return <p key={i} className="py-1 whitespace-pre-wrap text-dim">{b.text}</p>;
          case "button": return <Btn key={id} kind={b.main ? "main" : ""} className="my-2 mr-2" onClick={() => press(b, () => act(b.id))}>{b.label}</Btn>;
          case "toggle": return <Row key={id} title={b.label}><Toggle label={b.label} on={b.value} onChange={(value) => act(b.id, { value })} /></Row>;
          case "progress": return <div key={i} className="py-2">{b.label}<div className="mt-1 h-1.5 rounded bg-line"><div className="h-full rounded bg-accent" style={{ width: `${b.value * 100}%` }} /></div></div>;
          case "input": return <Row key={id} title={b.label}><TextField label={b.label} value={b.value} onSave={(value) => act(b.id, { value })} /></Row>;
          case "select": return <Row key={id} title={b.label}><Choice title={b.label} value={b.value} options={b.options.map((o) => ({ id: o.id, name: o.title }))} onPick={(value) => act(b.id, { value })} /></Row>;
          case "editor": return <Editor key={id} label={b.label} value={b.value} save={b.save} onSave={(value) => act(b.id, { value })} />;
          case "tiles": return (
            <div key={id} className={`my-3 grid gap-3 ${b.columns ? "" : "grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]"}`} style={b.columns ? { gridTemplateColumns: `repeat(${b.columns}, minmax(0, 1fr))` } : undefined}>
              {b.items.map((x, j) => (x.id
                ? <button key={x.id} data-f type="button" aria-label={[x.title, x.subtitle].filter(Boolean).join(", ")} onClick={() => act(b.id, { item: x.id })} className={`relative flex min-w-0 flex-col items-center rounded bg-raised p-2 text-center ${x.on ? "ring-2 ring-accent" : ""}`}>
                    {x.image && <Picture box={box} src={x.image} whole className="size-16" />}
                    {x.badge && <span className="absolute top-1 right-2">{x.badge}</span>}
                    {x.bad && <span className="absolute top-2 left-2 size-2 rounded-full bg-bad" />}
                    <span className="w-full truncate text-sm font-semibold">{x.title}</span>
                    {x.subtitle && <span className="w-full truncate text-xs text-dim">{x.subtitle}</span>}
                  </button>
                : <div key={j} className="min-h-28 rounded bg-raised/30" />))}
            </div>
          );
          case "numbers": return <Numbers key={id} label={b.label} min={b.min} max={b.max} items={b.items} onSave={(value) => act(b.id, { value })} />;
          case "log": return <Log key={id} text={b.text} />;
          case "secret": return <Secret key={id} box={box} name={b.id} />;
          case "images": return (
            <div key={id} className="my-3 grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
              {b.items.map((x) => (
                <div key={x.id}>
                  <button data-f type="button" aria-label={x.title} className="block w-full rounded" onClick={() => setBig(x.id)}><Picture box={box} src={x.image} className="aspect-video w-full rounded" /></button>
                  <div className="mt-1 truncate text-sm text-dim">{x.title}</div>
                </div>
              ))}
              {b.items.filter((x) => x.id === big).map((x) => (
                <Dialog key={x.id} wide title={x.title} onClose={() => setBig(null)}>
                  <Picture box={box} src={x.image} alt={x.title} className="aspect-video w-full rounded" />
                  <div className="flex flex-wrap justify-end gap-3">
                    {x.more.map((m) => <Btn key={m.id} onClick={() => press(m, () => { setBig(null); act(b.id, { item: x.id, action: m.id }); })}>{m.label}</Btn>)}
                    <Btn data-first onClick={() => setBig(null)}>Close</Btn>
                  </div>
                </Dialog>
              ))}
            </div>
          );
          case "list": return b.items.map((x, j) => (
            <div key={`${id}-${x.id}-${j}`} className="flex items-center gap-4 border-b border-line last:border-0">
              {x.image && <Picture box={box} src={x.image} className="size-12 rounded" />}
              <div className="min-w-0 flex-1 [&>div]:border-0">
                <Row title={x.title} hint={x.subtitle}>
                  {x.action && <Btn onClick={() => act(b.id, { item: x.id })}>{x.action}</Btn>}
                  {x.more.map((m) => <Btn key={m.id} onClick={() => press(m, () => act(b.id, { item: x.id, action: m.id }))}>{m.label}</Btn>)}
                  {x.on !== null && <span className="flex items-center gap-2 text-sm text-dim">{x.onLabel}<Toggle label={`${x.onLabel || "On"}: ${x.title}`} on={x.on} onChange={(value) => act(b.id, { item: x.id, value })} /></span>}
                </Row>
              </div>
            </div>
          ));
        }
      })}
      {sure && <Confirm title={`${sure.label}?`} yes={sure.label} onClose={() => setSure(null)} onYes={sure.go}><p>{sure.text}</p></Confirm>}
    </>
  );
}
