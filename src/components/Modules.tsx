// The Modules tab in the settings: everything about turning modules on and off, in one place.
import { useState } from "react";
import { api, standalone, type Box, type State } from "../api";
import { Blocks, Secret } from "../modules/Blocks";
import { attempt, set, useStore } from "../state/store";
import { ModuleSettings } from "./SettingsTab";
import { Btn, Dialog, Row, Toggle } from "./ui";

export function ModulesTab({ data }: { data: State }) {
  const { moduleUi } = useStore();
  const [review, setReview] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null), [settings, setSettings] = useState<string | null>(null);
  const list = data.boxes.filter((b) => b.module).sort((a, b) => a.name.localeCompare(b.name));
  const find = (id: string | null) => list.find((b) => b.id === id);
  const [r, o, c] = [find(review), find(open), find(settings)];
  if (!list.length) return <p className="text-dim">No modules yet. They come with some repositories, and add things like mods, downloads or sounds.</p>;
  return (
    <>
      {list.map((b) => {
        const m = b.module!, alone = standalone(b), ui = moduleUi[b.id];
        const from = data.repos.find((x) => x.id === b.repo_id)?.title;
        const hint = m.changed ? <span className="text-warn">Changed since you approved it. Turn it on to review it again.</span> : alone ? b.description : `Adds to ${b.name}${b.installed ? "" : ", which isn't installed yet"}`;
        return (
          <Row key={b.id} title={b.name} hint={<>{hint}{from && <span className="block">From {from}</span>}</>}>
            {b.source && !b.installed && <Btn kind="main" disabled={b.busy} onClick={() => set({ install: b.id })}>{b.busy ? "Installing..." : `Install ${b.name}`}</Btn>}
            {m.enabled && alone && !!ui?.tabs.length && <Btn onClick={() => setOpen(b.id)}>Open</Btn>}
            {m.enabled && hasSettings(b) && <Btn onClick={() => setSettings(b.id)}>Settings</Btn>}
            <Toggle label={`${b.name} module`} on={m.enabled} onChange={(on) => (on ? setReview(b.id) : attempt(api.moduleEnable(b.id, false, m.code_sha256)))} />
          </Row>
        );
      })}
      {r && <Review box={r} onClose={() => setReview(null)} />}
      {o && <ModuleWindow box={o} onClose={() => setOpen(null)} />}
      {c && <Dialog title={`${c.name} settings`} onClose={() => setSettings(null)}><div><ModuleSettings box={c} />{c.secrets?.map((s) => <Secret key={s.name} box={c.id} name={s.name} />)}</div></Dialog>}
    </>
  );
}

const hasSettings = (b: Box) => !!b.secrets?.length || Object.keys((b.module!.def.settings_schema as { properties?: object } | null)?.properties ?? {}).length > 0;

function Review({ box, onClose }: { box: Box; onClose: () => void }) {
  const m = box.module!;
  return (
    <Dialog title={`Turn on the module for ${box.name}?`} onClose={onClose} foot={<>
      <Btn data-first onClick={onClose}>Cancel</Btn>
      <Btn kind="main" onClick={() => { onClose(); attempt(api.moduleEnable(box.id, true, m.code_sha256)); }}>Allow and turn on</Btn>
    </>}>
      <p className="text-dim">It runs in a sealed-off frame that can only do what you allow here. {m.explained.length ? "It asks permission to:" : "It asks for no permissions."}</p>
      <Allowed box={box} />
      <p className="text-xs break-all text-dim">Code SHA-256: {m.code_sha256}</p>
    </Dialog>
  );
}

const Allowed = ({ box }: { box: Box }) => (
  <ul className="flex flex-col gap-3">
    {box.module!.explained.map((p) => <li key={p.id}><b>{p.title}</b>{p.details.map((d) => <div key={d} className="text-sm break-all text-dim">{d}</div>)}</li>)}
  </ul>
);

/** Modules that you already approved on another computer: one question for all of them. */
export function LikeElsewhere({ boxes }: { boxes: Box[] }) {
  const [details, setDetails] = useState(false);
  const answer = (on: boolean) => attempt(api.modulesLikeElsewhere(boxes.map((b) => [b.id, b.module!.code_sha256]), on));
  const where = [...new Set(boxes.flatMap((b) => b.module!.elsewhere))].join(" and ");
  return (
    <Dialog title="Turn on your modules here too?" onClose={() => answer(false)} foot={<>
      <Btn onClick={() => setDetails(!details)}>{details ? "Hide details" : "What may they do?"}</Btn>
      <Btn onClick={() => answer(false)}>No</Btn>
      <Btn kind="main" data-first onClick={() => answer(true)}>Turn on</Btn>
    </>}>
      <p className="text-dim">You already use {boxes.length === 1 ? "this one" : "these"} on {where}. It's exactly the same code, with the same permissions.</p>
      {boxes.map((b) => <div key={b.id}><p className="text-lg font-bold">{b.name}</p>{details && <div className="mt-2 mb-3"><Allowed box={b} /></div>}</div>)}
    </Dialog>
  );
}

/** The screens of a module that doesn't belong to an app. */
function ModuleWindow({ box, onClose }: { box: Box; onClose: () => void }) {
  const tabs = useStore().moduleUi[box.id]?.tabs ?? [];
  const [tab, setTab] = useState(""), here = tabs.find((t) => t.id === tab) ?? tabs[0];
  return (
    <Dialog wide title={box.name} onClose={onClose}>
      {tabs.length > 1 && <div role="tablist" className="flex flex-wrap gap-1 border-b border-line pb-2">{tabs.map((t) => <button key={t.id} data-f type="button" role="tab" aria-selected={t === here} onClick={() => setTab(t.id)} className={`rounded px-3 py-1.5 font-semibold ${t === here ? "text-accent" : "text-dim focus:text-ink"}`}>{t.title}</button>)}</div>}
      <div>{here && <Blocks box={box.id} blocks={here.blocks} />}</div>
      <div className="flex justify-end"><Btn onClick={onClose}>Close</Btn></div>
    </Dialog>
  );
}
