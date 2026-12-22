import { Btn, Choice, Row, TextField, Toggle } from "../components/ui";
import { tell } from "./ModuleHost";
import type { Block } from "./ui";

/** Draws what a module asked for, in OpenClient's own style. */
export function Blocks({ box, blocks }: { box: string; blocks: Block[] }) {
  const act = (action: string, extra?: object) => tell(box, "action", { id: action, ...extra });
  return blocks.map((b, i) => {
    // Keys that stay the same when other lines appear above. Otherwise React makes a new button, and you lose your place.
    const id = "id" in b ? `${b.type}:${b.id}` : `${b.type}${i}`;
    switch (b.type) {
      case "heading": return <h3 key={i} className="mt-4 text-lg font-bold">{b.text}</h3>;
      case "text": return <p key={i} className="py-1 whitespace-pre-wrap text-dim">{b.text}</p>;
      case "button": return <Btn key={id} className="my-2 mr-2" onClick={() => act(b.id)}>{b.label}</Btn>;
      case "toggle": return <Row key={id} title={b.label}><Toggle label={b.label} on={b.value} onChange={(value) => act(b.id, { value })} /></Row>;
      case "progress": return <div key={i} className="py-2">{b.label}<div className="mt-1 h-1.5 rounded bg-line"><div className="h-full rounded bg-accent" style={{ width: `${b.value * 100}%` }} /></div></div>;
      case "input": return <div key={id} className="my-2 flex max-w-xl gap-2"><TextField label={b.label} placeholder={b.label} value={b.value} onSave={(value) => act(b.id, { value })} /></div>;
      case "select": return <Row key={id} title={b.label}><Choice title={b.label} value={b.value} options={b.options.map((o) => ({ id: o.id, name: o.title }))} onPick={(value) => act(b.id, { value })} /></Row>;
      case "list": return b.items.map((x, j) => (
        <Row key={`${id}-${x.id}-${j}`} title={x.title} hint={x.subtitle}>
          {x.action && <Btn onClick={() => act(b.id, { item: x.id })}>{x.action}</Btn>}
          {x.more.map((m) => <Btn key={m.id} onClick={() => act(b.id, { item: x.id, action: m.id })}>{m.label}</Btn>)}
        </Row>
      ));
    }
  });
}
