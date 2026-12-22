import { useEffect, useRef, useState } from "react";
import { api, fileUrl, type Box } from "../api";
import { Layer, type Action } from "../input/input";
import { tell } from "../modules/ModuleHost";
import type { Block } from "../modules/ui";
import { attempt, useStore } from "../state/store";
import { playtime, when } from "../format";
import { play } from "../sound";
import { AppearanceTab } from "./Appearance";
import { InstallWhere } from "./Folders";
import { ModuleSettings, SettingsTab } from "./SettingsTab";
import { Btn, Choice, Confirm, Dialog, Row, TextField, Toggle } from "./ui";

/** Draws what a module asked for, in OpenClient's own style. */
function Blocks({ box, blocks }: { box: string; blocks: Block[] }) {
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

function ModsTab({ box }: { box: Box }) {
  const [ask, setAsk] = useState(false);
  const m = box.module;
  if (!m) return <p className="text-dim">No mods or plugins. This tab fills up when a repo comes with a module for this app.</p>;
  return (
    <>
      <Row title={m.enabled ? "Module is on" : "Module is off"} hint={m.enabled ? "If its code or permissions change, it turns off until you approve it again." : "See what it wants to do before you turn it on."}>
        {m.enabled ? <Btn onClick={() => attempt(api.moduleEnable(box.id, false, m.code_sha256))}>Turn off</Btn> : <Btn kind="main" onClick={() => setAsk(true)}>Review and turn on</Btn>}
      </Row>
      {m.enabled && <ModuleSettings box={box} />}
      {ask && (
        <Dialog title={`Turn on the module for ${box.name}?`} onClose={() => setAsk(false)}>
          <p className="text-dim">It runs in a sealed-off frame that can only do what you allow here. {m.explained.length ? "It asks permission to:" : "It asks for no permissions."}</p>
          <ul className="flex flex-col gap-3">
            {m.explained.map((p) => <li key={p.id}><b>{p.title}</b>{p.details.map((d) => <div key={d} className="text-sm break-all text-dim">{d}</div>)}</li>)}
          </ul>
          <p className="text-xs break-all text-dim">Code SHA-256: {m.code_sha256}</p>
          <div className="flex justify-end gap-3">
            <Btn data-first onClick={() => setAsk(false)}>Cancel</Btn>
            <Btn kind="main" onClick={() => { setAsk(false); attempt(api.moduleEnable(box.id, true, m.code_sha256)); }}>Allow and turn on</Btn>
          </div>
        </Dialog>
      )}
    </>
  );
}

function Overview({ box }: { box: Box }) {
  const { logs } = useStore();
  const [open, setOpen] = useState(false), log = logs[box.id] ?? [], end = useRef<HTMLPreElement>(null);
  useEffect(() => { end.current?.scrollTo(0, end.current.scrollHeight); }, [log.length, open]);
  return (
    <>
      {box.description && <p className="mb-2 max-w-prose">{box.description}</p>}
      {box.source && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
          <dt className="text-dim">Source</dt><dd>github.com/{box.source}</dd>
          <dt className="text-dim">Installed</dt><dd>{box.installed?.version ?? "No"}</dd>
          <dt className="text-dim">Newest</dt><dd>{box.latest?.tag ?? "No releases found"}{box.prerelease && <span className="text-dim"> (develop versions are on)</span>}{box.skipped && box.skipped === box.latest?.tag && <span className="text-dim"> (skipped, because you went back from it)</span>}</dd>
          {box.installed && <><dt className="text-dim">SHA-256</dt><dd className="text-sm break-all">{box.installed.sha256} <span className="text-dim">{box.installed.verified ? "(matches the published hash)" : "(the project publishes no hash to compare with)"}</span></dd></>}
        </dl>
      )}
      <Btn className="mt-4" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide log" : "Show log"}</Btn>
      {open && <pre ref={end} data-f tabIndex={0} aria-label="Log" className="scroll mt-3 max-h-56 rounded bg-[#0a0e14] p-3 text-xs whitespace-pre-wrap">{log.join("\n") || "Nothing yet."}</pre>}
    </>
  );
}

export function BoxModal({ box, start, onClose }: { box: Box; start: string; onClose: () => void }) {
  const { progress, moduleUi, data } = useStore();
  const [tab, setTab] = useState(start), [trust, setTrust] = useState(false), [where, setWhere] = useState(false), [starting, setStarting] = useState(false);
  const extra = moduleUi[box.id]?.tabs ?? [];
  const tabs = [["overview", "Overview"], ["appearance", "Appearance"], ["settings", "Settings"], ["mods", "Mods / Plugins"], ...extra.map((t) => [`m:${t.id}`, t.title])];
  const here = tabs.some((t) => t[0] === tab) ? tab : "overview"; // a module tab can disappear
  const seen = useRef(here);
  useEffect(() => {
    if (seen.current !== here) document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    seen.current = here;
  }, [here]);
  const p = progress[box.id], pct = p?.total ? Math.round((p.done / p.total) * 100) : 0;
  const launch = async (sure: boolean) => {
    setStarting(true); // it may first get your newest saves from the backup
    const ok = await attempt(api.launch(box.id, sure));
    setStarting(false);
    if (ok === false) setTrust(true); else if (ok) play("launch");
  };
  const install = () => (data!.libraries.length > 1 ? setWhere(true) : attempt(api.install(box.id)));
  const primary: { label: string; kind: "main" | "play" | ""; run?: () => void } =
    box.busy ? { label: p?.stage ? `${p.stage}${p.stage === "Downloading" ? ` ${pct}%` : "..."}` : "Working...", kind: "" }
    : box.running ? { label: "Running", kind: "" }
    : starting ? { label: "Starting...", kind: "" }
    : !box.installed ? { label: box.file ? "Install" : "No download for this system", kind: box.file ? "main" : "", run: box.file ? install : undefined }
    : box.has_update ? { label: `Update to ${box.latest!.tag}`, kind: "main", run: () => attempt(api.install(box.id)) }
    : { label: "Launch", kind: "play", run: () => launch(false) };
  const on = (a: Action) => {
    const step = a === "filter" ? 1 : a === "filterBack" ? -1 : 0;
    if (step) setTab(tabs[(tabs.findIndex((t) => t[0] === here) + step + tabs.length) % tabs.length][0]);
    else if (a === "art") setTab("appearance");
    else if (a === "back") onClose();
  };
  return (
    <div className="fixed inset-0 z-10 bg-black/60 p-[4vh_5vw]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer on={on} label={box.name} className="mx-auto flex h-full max-w-6xl flex-col overflow-hidden rounded-lg bg-panel shadow-2xl">
        <div className="relative flex shrink-0 flex-col justify-end gap-4 px-8 pt-14 pb-5" style={{ background: box.appearance.tint ?? "#1d2733" }}>
          {box.artwork.hero && <img src={fileUrl(box.artwork.hero)} alt="" className="absolute inset-0 size-full object-cover" />}
          <div className="absolute inset-0 bg-linear-to-t from-panel to-panel/20" />
          <div className="relative">{box.artwork.logo ? <img src={fileUrl(box.artwork.logo)} alt={box.name} className="h-20 max-w-md object-contain object-left drop-shadow-lg" /> : <h2 className="text-4xl font-extrabold">{box.name}</h2>}</div>
          <div className="relative flex flex-wrap gap-3">
            {box.source && <Btn data-first kind={primary.kind} disabled={!primary.run} onClick={primary.run} className="min-w-44 !py-3 text-lg">{primary.label}</Btn>}
            {box.has_update && !box.busy && !box.running && <Btn onClick={() => launch(false)}>Launch {box.installed!.version}</Btn>}
            <Btn onClick={() => attempt(api.edit(box.id, { favorite: !box.favorite }))}>{box.favorite ? "★ Favorite" : "☆ Add to favorites"}</Btn>
            {box.source && (
              <dl className="ml-auto flex items-center gap-6 text-sm">
                <div><dt className="text-xs font-bold tracking-wide text-dim uppercase">Play time</dt><dd className="font-semibold">{playtime(box.played)}</dd></div>
                <div><dt className="text-xs font-bold tracking-wide text-dim uppercase">Last played</dt><dd className="font-semibold">{when(box.last_played)}</dd></div>
              </dl>
            )}
            <Btn className={box.source ? "" : "ml-auto"} onClick={onClose}>Close</Btn>
          </div>
          <div className="relative h-1 rounded bg-line/60">{box.busy && <div className="h-full rounded bg-accent" style={{ width: `${pct}%` }} />}</div>
        </div>
        <div className="flex shrink-0 gap-1 border-b border-line px-6" role="tablist">
          {tabs.map(([id, title]) => (
            <button key={id} data-f type="button" role="tab" aria-selected={id === here} onClick={() => setTab(id)}
              className={`my-1.5 rounded px-3 py-1.5 font-semibold ${id === here ? "text-accent" : "text-dim focus:text-ink"}`}>{title}</button>
          ))}
        </div>
        <div className="scroll flex-1 px-8 py-5">
          {here === "overview" && <Overview box={box} />}
          {here === "appearance" && <AppearanceTab box={box} />}
          {here === "settings" && <SettingsTab box={box} />}
          {here === "mods" && <ModsTab box={box} />}
          {extra.filter((t) => `m:${t.id}` === here).map((t) => <Blocks key={t.id} box={box.id} blocks={t.blocks} />)}
        </div>
      </Layer>
      {where && <InstallWhere box={box} onClose={() => setWhere(false)} />}
      {trust && (
        <Confirm title={`Run ${box.name}?`} yes="Run it" onClose={() => setTrust(false)} onYes={() => launch(true)}>
          <p>This program was downloaded from github.com/{box.source}. It can do anything on this computer that you can. Only run it if you trust that project.</p>
          <p>OpenClient asks this once per app.</p>
        </Confirm>
      )}
    </div>
  );
}
