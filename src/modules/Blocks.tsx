import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Btn, Choice, Confirm, Dialog, Row, TextField, Toggle } from "../components/ui";
import { attempt, toast, useStore } from "../state/store";
import { tell } from "./ModuleHost";
import type { Block, Picture as Src } from "./ui";

/** Pictures we already have, so scrolling back doesn't load them again. */
const seen = new Map<string, string>();

function Picture({ box, src, className, alt = "" }: { box: string; src: Src; className: string; alt?: string }) {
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
  return <div ref={ref} className={`shrink-0 overflow-hidden bg-raised ${className}`}>{data && <img src={data} alt={alt} className="size-full object-cover" />}</div>;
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
  return (
    <>
      {blocks.map((b, i) => {
        // Keys that stay the same when other lines appear above. Otherwise React makes a new button, and you lose your place.
        const id = "id" in b ? `${b.type}:${b.id}` : `${b.type}${i}`;
        switch (b.type) {
          case "heading": return <h3 key={i} className="mt-4 text-lg font-bold">{b.text}</h3>;
          case "text": return <p key={i} className="py-1 whitespace-pre-wrap text-dim">{b.text}</p>;
          case "button": return <Btn key={id} kind={b.main ? "main" : ""} className="my-2 mr-2" onClick={() => press(b, () => act(b.id))}>{b.label}</Btn>;
          case "toggle": return <Row key={id} title={b.label}><Toggle label={b.label} on={b.value} onChange={(value) => act(b.id, { value })} /></Row>;
          case "progress": return <div key={i} className="py-2">{b.label}<div className="mt-1 h-1.5 rounded bg-line"><div className="h-full rounded bg-accent" style={{ width: `${b.value * 100}%` }} /></div></div>;
          case "input": return <Row key={id} title={b.label}><TextField label={b.label} value={b.value} onSave={(value) => act(b.id, { value })} /></Row>;
          case "select": return <Row key={id} title={b.label}><Choice title={b.label} value={b.value} options={b.options.map((o) => ({ id: o.id, name: o.title }))} onPick={(value) => act(b.id, { value })} /></Row>;
          case "editor": return <Editor key={id} label={b.label} value={b.value} save={b.save} onSave={(value) => act(b.id, { value })} />;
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
