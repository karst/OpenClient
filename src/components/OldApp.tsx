// "You already had this app": moves its saves and settings to OpenClient, and uninstalls the old one.
import { useState } from "react";
import { api, type Box, type Diff, type SettingPick, type State } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { Btn, Choice, Confirm, Dialog, Row, Toggle, size } from "./ui";

type Same = "newest" | "mine" | "old";
type After = "bin" | "delete" | "leave";

const bin = (os: string) => (os === "windows" ? "Recycle Bin" : "Trash");
const SAME = [{ id: "newest", name: "The newest one wins" }, { id: "mine", name: "The one in OpenClient wins" }];
const after = (os: string) => [{ id: "bin", name: `Move it to the ${bin(os)}` }, { id: "delete", name: "Delete it right away" }, { id: "leave", name: "Leave it there" }];
const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

const pick = ({ file, section, key }: Diff): SettingPick => ({ file, section, key });
const same = (a: SettingPick, b: SettingPick) => a.file === b.file && a.section === b.section && a.key === b.key;

/** Every setting that's different, with both values next to each other. The first one is what you have now. */
function ChooseSettings({ title, intro, list, mine = "OpenClient", other, yes, onBack, onDone }: { title: string; intro: string; list: Diff[]; mine?: string; other: string; yes: string; onBack: () => void; onDone: (take: SettingPick[]) => void }) {
  const [take, setTake] = useState<SettingPick[]>([]);
  const on = (d: Diff) => take.some((t) => same(t, d));
  const put = (d: Diff, v: boolean) => setTake((l) => (v ? [...l.filter((t) => !same(t, d)), pick(d)] : l.filter((t) => !same(t, d))));
  const option = (d: Diff, v: boolean, who: string, value: string | null) => (
    <button data-f type="button" aria-pressed={on(d) === v} onClick={() => put(d, v)} aria-label={`${who}: ${value ?? "standard"}`}
      className={`min-w-0 flex-1 rounded border-2 px-3 py-1.5 text-left ${on(d) === v ? "border-accent bg-accent/15" : "border-transparent bg-raised"}`}>
      <span className="block text-xs text-dim">{who}</span><span className="block break-all">{value ?? "The app's standard"}</span>
    </button>
  );
  return (
    <Dialog wide title={title} onClose={onBack} foot={<>
      <Btn onClick={onBack}>Back</Btn>
      <Btn kind="main" data-first onClick={() => onDone(take)}>{yes}</Btn>
    </>}>
      <p className="text-dim">{intro}</p>
      <div className="flex flex-wrap gap-2">
        <Btn onClick={() => setTake([])}>{mine === "OpenClient" ? "Keep all of OpenClient" : "Keep all as they are now"}</Btn>
        <Btn onClick={() => setTake(list.map(pick))}>Use all from "{other}"</Btn>
      </div>
      {[...new Set(list.map((d) => d.file))].map((file) => (
        <section key={file}>
          <h3 className="mt-4 mb-1 font-bold">{file.split("/").pop()}</h3>
          {list.filter((d) => d.file === file).map((d) => {
            const code = [d.section, d.key].filter(Boolean).join(" / ");
            return (
              <Row key={code} title={d.title || code || "All settings in this file"} hint={d.title && d.title !== code ? code : !code ? "OpenClient doesn't have this file yet" : undefined}>
                <div className="flex w-full gap-2">{option(d, false, mine, d.now)}{option(d, true, other, d.other)}</div>
              </Row>
            );
          })}
        </section>
      ))}
    </Dialog>
  );
}

/** In an app's settings, after you moved it in: choose again, or go back to the standard. */
export function OldSettings({ box }: { box: Box }) {
  const [found, setFound] = useState<{ old: boolean; list: Diff[] } | null>(null), [reset, setReset] = useState(false);
  const look = async () => { const r = await attempt(api.beforeSettings(box.id, true)); if (r && !r.list.length) toast("There's no difference with the settings from before."); else if (r) setFound(r); };
  const use = async (take: SettingPick[]) => { setFound(null); if (take.length && (await attempt(api.beforeRedo(box.id, take).then(() => true)))) toast(`${take.length} setting${take.length === 1 ? "" : "s"} changed. The old ones are kept in a backup.`); };
  if (!box.old_settings || !(box.old_redo || box.data_used)) return null;
  const off = box.busy || box.running;
  return (
    <>
      <Row title={`Settings of ${box.name}`} hint={box.old_redo ? "Something not working after you moved your old app in? Compare the settings one by one, or start with the standard ones" : "Not working right? Start with the standard settings. Your saves stay"}>
        {box.old_redo && <Btn disabled={off} onClick={look}>Compare</Btn>}
        <Btn disabled={off} onClick={() => setReset(true)}>Use the standard ones</Btn>
      </Row>
      {found && <ChooseSettings title={`Settings of ${box.name}`} list={found.list} mine="Now" other={found.old ? "Old app" : "Before moving"} yes="Use these settings" onBack={() => setFound(null)} onDone={use}
        intro={found.old ? "Left is what you use now, right is what your old app had." : "Left is what you use now, right is the version that was put away when you moved your old app in."} />}
      {reset && (
        <Confirm title={`Use the standard settings of ${box.name}?`} yes="Use the standard ones" onClose={() => setReset(false)} onYes={() => attempt(api.beforeReset(box.id).then(() => toast("Done. Your saves are still there, and the old settings are in a backup.")))}>
          <p>This also resets things like controller buttons. Your saves stay, and a copy of your current settings is kept.</p>
          {box.save_folders.length > 0 && !box.no_backup && <p>Settings that are in your backup change on your other computers too.</p>}
        </Confirm>
      )}
    </>
  );
}

export function OldApp({ box, onClose }: { box: Box; onClose: () => void }) {
  const { data, progress } = useStore();
  const { os, oldRules } = data!;
  // What was found when this opened. While it's moving, the list changes.
  const [old] = useState(box.old!);
  const removable = old.programs.filter((p) => p.how !== "hand"), has = old.new + old.both + old.settings > 0;
  const [move, setMove] = useState(has), [off, setOff] = useState<string[]>([]);
  const [wins, setWins] = useState<Same>(oldRules.same === "ask" ? "newest" : oldRules.same), [always, setAlways] = useState(false);
  const [folder, setFolder] = useState<After>(oldRules.folder === "ask" ? "bin" : oldRules.folder);
  const [state, setState] = useState<"ask" | "busy" | string[]>("ask"), [list, setList] = useState<Diff[] | null>(null);
  const gone = removable.filter((p) => !off.includes(p.id));
  const p = progress[box.id];

  // Settings are never moved without asking: first show the ones that are different.
  const next = async () => {
    if (!move || !old.settings) return go([]);
    const r = await attempt(api.beforeSettings(box.id, false));
    if (r) { if (r.list.length) setList(r.list); else go([]); }
  };
  const go = async (take: SettingPick[]) => {
    setList(null);
    setState("busy");
    // Remember what you chose, so it doesn't ask that again.
    if (move) await attempt(api.beforeRules(always && wins !== "old" ? wins : oldRules.same, folder));
    const notes = await attempt(api.beforeMove(box.id, move, wins, folder, gone.map((x) => x.id), take));
    setState(notes ?? "ask");
  };
  const later = () => { attempt(api.beforeLater(box.id)); onClose(); };

  if (Array.isArray(state)) return (
    <Dialog title="Done" onClose={onClose} foot={<Btn kind="main" data-first onClick={onClose}>OK</Btn>}>
      {state.map((l) => <p key={l} className="break-words">{l}</p>)}
    </Dialog>
  );
  if (state === "busy") return (
    <Dialog title={p?.stage || "One moment..."} onClose={() => {}}>
      <p className="text-dim">{gone.some((x) => x.how === "ask") ? "The old app's own uninstaller can open in another window. Finish that first." : "Keep OpenClient open until this is done."}</p>
      <div className="h-1.5 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-[width]" style={{ width: `${p?.total ? (p.done / p.total) * 100 : 0}%` }} /></div>
      <button data-f data-first type="button" className="sr-only">Working</button>
    </Dialog>
  );
  if (list) return <ChooseSettings title="Which settings do you want?" list={list} other="Old app" yes={gone.length ? "Move and uninstall" : "Move to OpenClient"} onBack={() => setList(null)} onDone={go}
    intro="These are different in your old app. OpenClient's stay, unless you choose the other one." />;
  return (
    <Dialog wide title={`You already had ${box.name}`} onClose={later} foot={<>
      <Btn onClick={later}>Not now</Btn>
      <Btn kind="main" data-first disabled={!move && !gone.length} onClick={next}>{move && old.settings > 0 ? "Next: settings" : move ? (gone.length ? "Move and uninstall" : "Move to OpenClient") : "Uninstall"}</Btn>
    </>}>
      <p className="text-dim">It was on this computer before. OpenClient can keep everything together in one folder. Close the old app first.</p>
      <div>
        {has && (
          <Row title="Move its saves and settings" hint={<>{old.folders.map((f) => <span key={f} className="block break-all">{f}</span>)}{files(old.files)}, {size(old.size)}</>}>
            <Toggle label="Move its saves and settings" on={move} onChange={setMove} />
          </Row>
        )}
        {move && old.settings > 0 && <Row title={`${old.settings} setting${old.settings === 1 ? " is" : "s are"} different`} hint="You choose per setting in the next step. OpenClient's stay unless you say so"><span /></Row>}
        {move && old.both > 0 && (
          <Row title={`${files(old.both)} ${old.both === 1 ? "is" : "are"} also in OpenClient, but different`} hint="The other version goes to a folder with backups, so nothing is lost">
            <Choice title="Which one wins?" value={wins} options={[...SAME, { id: "old", name: "The old one wins" }]} onPick={(v) => setWins(v as Same)} />
          </Row>
        )}
        {move && old.both > 0 && oldRules.same === "ask" && wins !== "old" && (
          <Row title="Always do this" hint="Doesn't ask again for other apps. You can change it in Settings > Storage"><Toggle label="Always do this" on={always} onChange={setAlways} /></Row>
        )}
        {move && oldRules.folder === "ask" && (
          <Row title="The old folder, once everything is copied and checked" hint="OpenClient remembers this. You can change it in Settings > Storage">
            <Choice title="What should happen to the old folder?" value={folder} options={after(os)} onPick={(v) => setFolder(v as After)} />
          </Row>
        )}
        {removable.map((x) => (
          <Row key={x.id} title={`Uninstall the old ${x.name}`} hint={`${x.version && !x.name.includes(x.version) ? `Version ${x.version}. ` : ""}${x.how === "ask" ? "Its own uninstaller opens" : "Without more questions, but your system may ask for permission"}`}>
            <Toggle label={`Uninstall the old ${x.name}`} on={!off.includes(x.id)} onChange={(on) => setOff((l) => (on ? l.filter((i) => i !== x.id) : [...l, x.id]))} />
          </Row>
        ))}
        {old.programs.filter((x) => x.how === "hand").map((x) => <p key={x.id} className="py-3 text-dim">{x.name} is also installed by your system. OpenClient can't remove that one.</p>)}
      </div>
    </Dialog>
  );
}

/** In Settings > Storage: what you want every time. */
export function OldRules({ data }: { data: State }) {
  const { same, folder } = data.oldRules, ask = { id: "ask", name: "Ask me" };
  const [looked, setLooked] = useState<string[] | "busy" | null>(null), [open, setOpen] = useState<string | null>(null);
  const scan = async () => { setLooked("busy"); setLooked((await attempt(api.beforeScan())) ?? null); };
  const found = data.boxes.filter((b) => b.old), box = data.boxes.find((b) => b.id === open);
  return (
    <>
      <h3 className="mt-8 mb-1 text-lg font-bold">Apps you already had</h3>
      <p className="mb-2 text-dim">If you had an app before OpenClient, its saves and settings can move in.</p>
      <Row title="Look for them" hint={looked === "busy" ? "Looking through your folders..." : !looked ? "OpenClient does this once per app. Press this to look again" : !looked.length ? "None of your apps say where to look yet. Check for updates first" : `Looked for ${looked.join(", ")}. ${found.length ? "" : "Nothing found"}`}>
        <Btn disabled={looked === "busy"} onClick={scan}><span aria-hidden>↻</span> {looked === "busy" ? "Scanning..." : "Scan again"}</Btn>
      </Row>
      {found.map((b) => (
        <Row key={b.id} title={b.name} hint={<>{[...b.old!.folders, ...b.old!.programs.map((p) => `Installed: ${p.name} ${p.name.includes(p.version) ? "" : p.version}`)].map((f) => <span key={f} className="block break-all">{f}</span>)}{b.old!.files > 0 && `${files(b.old!.files)}, ${size(b.old!.size)}`}{!b.installed && !b.busy && <span className="block">You haven't installed it in OpenClient yet</span>}</>}>
          <Btn disabled={b.busy || b.running} onClick={() => setOpen(b.id)}>Move to OpenClient</Btn>
        </Row>
      ))}
      <Row title="A file is in both places" hint="The other version is always kept as a backup">
        <Choice title="Which one wins?" value={same} options={[ask, ...SAME]} onPick={(v) => attempt(api.beforeRules(v, folder))} />
      </Row>
      <Row title="The old folder, after moving">
        <Choice title="What should happen to the old folder?" value={folder} options={[ask, ...after(data.os)]} onPick={(v) => attempt(api.beforeRules(same, v))} />
      </Row>
      {box && <OldApp key={box.id} box={box} onClose={() => setOpen(null)} />}
    </>
  );
}
