// The Modules tab in the settings: everything about turning modules on and off, in one place.
import { useState } from "react";
import { api, standalone, type Box, type State } from "../api";
import { Blocks, Secret } from "../modules/Blocks";
import { attempt, set, toast, useStore } from "../state/store";
import { ModuleSettings } from "./SettingsTab";
import { Btn, Confirm, Dialog, Row, Toggle } from "./ui";

export function ModulesTab({ data }: { data: State }) {
  const { moduleUi } = useStore();
  const [review, setReview] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null), [settings, setSettings] = useState<string | null>(null);
  const [browse, setBrowse] = useState(false), [remove, setRemove] = useState<string | null>(null);
  const list = data.boxes.filter((b) => b.module).sort((a, b) => a.name.localeCompare(b.name));
  const find = (id: string | null) => list.find((b) => b.id === id);
  const [r, o, c, gone] = [find(review), find(open), find(settings), find(remove)];
  const offers = data.repos.flatMap((x) => x.entries), more = offers.filter((e) => e.here && !data.boxes.some((b) => b.id === e.id)).length;
  return (
    <>
      <Row title="Module browser" hint={!offers.length ? "Add a repository with modules first, under Repositories" : more ? `${more} more to choose from` : "You have them all"}>
        <Btn kind={list.length ? "" : "main"} disabled={!offers.length} onClick={() => setBrowse(true)}>Browse</Btn>
      </Row>
      {!list.length && <p className="mt-3 text-dim">No modules yet. They add things like mods, downloads or sounds.</p>}
      {list.map((b) => {
        const m = b.module!, alone = standalone(b), ui = moduleUi[b.id];
        const from = data.repos.find((x) => x.id === b.repo_id)?.title;
        const hint = m.changed ? <span className="text-warn">Changed since you approved it. Turn it on to review it again.</span> : alone ? offers.find((e) => e.id === b.id)?.about ?? b.description : `Adds to ${b.name}${b.installed ? "" : ", which isn't installed yet"}`;
        return (
          <Row key={b.id} title={b.name} hint={<>{hint}{from && <span className="block">From {from}</span>}</>}>
            {b.source && !b.installed && <Btn kind="main" disabled={b.busy} onClick={() => set({ install: b.id })}>{b.busy ? "Installing..." : `Install ${b.name}`}</Btn>}
            {m.enabled && alone && !!ui?.tabs.length && <Btn onClick={() => setOpen(b.id)}>Open</Btn>}
            {m.enabled && hasSettings(b) && <Btn onClick={() => setSettings(b.id)}>Settings</Btn>}
            <Btn disabled={b.busy || b.running} onClick={() => setRemove(b.id)}>Remove</Btn>
            <Toggle label={`${b.name} module`} on={m.enabled} onChange={(on) => (on ? setReview(b.id) : attempt(api.moduleEnable(b.id, false, m.code_sha256)))} />
          </Row>
        );
      })}
      {browse && <ModuleBrowser data={data} onClose={() => setBrowse(false)} />}
      {gone && <RemoveModule box={gone} onClose={() => setRemove(null)} />}
      {r && <Review box={r} onClose={() => setReview(null)} />}
      {o && <ModuleWindow box={o} onClose={() => setOpen(null)} />}
      {c && <Dialog title={`${c.name} settings`} onClose={() => setSettings(null)}><div><ModuleSettings box={c} />{c.secrets?.map((s) => <Secret key={s.name} box={c.id} name={s.name} />)}</div></Dialog>}
    </>
  );
}

const hasSettings = (b: Box) => !!b.secrets?.length || Object.keys((b.module!.def.settings_schema as { properties?: object } | null)?.properties ?? {}).length > 0;

/** Everything your side repos offer. You pick what you want, the rest stays out of the way. */
export function ModuleBrowser({ data, repo, onClose }: { data: State; repo?: string; onClose: () => void }) {
  const [busy, setBusy] = useState(""), [fresh, setFresh] = useState(""), [remove, setRemove] = useState("");
  const repos = data.repos.filter((r) => r.entries.length && (!repo || r.id === repo));
  const box = (id: string) => data.boxes.find((b) => b.id === id);
  const add = async (r: string, id: string) => {
    setBusy(id);
    if ((await attempt(api.pickModule(r, id).then(() => true)))) setFresh(id);
    setBusy("");
  };
  const ask = box(fresh), gone = box(remove);
  return (
    <Dialog wide title={repos.length === 1 ? repos[0].title : "Module browser"} onClose={onClose} foot={<Btn onClick={onClose}>Close</Btn>}>
      {repos.map((r) => (
        <div key={r.id}>
          {repos.length > 1 && <h3 className="mt-2 mb-1 font-bold text-accent">{r.title}</h3>}
          {r.entries.map((e) => (
            <div key={e.id} className="flex items-center gap-4 border-b border-line py-3 last:border-0">
              <div className="min-w-0 flex-1">
                <div><b className="text-lg">{e.name}</b> <b className="text-sm text-dim">by {e.author}</b></div>
                <div className="text-sm break-words text-dim">{e.about}</div>
              </div>
              {!e.here ? <span className="text-sm text-dim">Not for this system</span>
                : box(e.id) ? <Btn disabled={!!busy || box(e.id)!.busy || box(e.id)!.running} aria-label={`Remove ${e.name}`} onClick={() => setRemove(e.id)}>Remove</Btn>
                : <Btn kind="main" disabled={!!busy} aria-label={`Add ${e.name}`} onClick={() => add(r.id, e.id)}>{busy === e.id ? "Adding..." : "Add"}</Btn>}
            </div>
          ))}
        </div>
      ))}
      {/* A new module only stays if you allow what it asks for. */}
      {ask?.module && !ask.module.enabled && <Review box={ask} onClose={() => setFresh("")} onNo={() => attempt(api.unpickModule(ask.id))} />}
      {gone && <RemoveModule box={gone} onClose={() => setRemove("")} />}
    </Dialog>
  );
}

function RemoveModule({ box, onClose }: { box: Box; onClose: () => void }) {
  return (
    <Confirm title={`Remove ${box.name}?`} yes="Remove" onClose={onClose} onYes={async () => { if (await attempt(api.unpickModule(box.id).then(() => true))) toast(`Removed the ${box.name} module`); }}>
      <p>{box.installed ? `The module and its tiles go away. ${box.name} itself stays, with its saves, as a normal app.` : "You can add it again in the module browser."}</p>
    </Confirm>
  );
}

function Review({ box, onClose, onNo }: { box: Box; onClose: () => void; onNo?: () => void }) {
  const m = box.module!, no = () => { onClose(); onNo?.(); };
  return (
    <Dialog title={`Turn on the module for ${box.name}?`} onClose={no} foot={<>
      <Btn data-first onClick={no}>Cancel</Btn>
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
