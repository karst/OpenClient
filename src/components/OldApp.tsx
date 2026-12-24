// "You already had this app": moves its saves and settings to OpenClient, and uninstalls the old one.
import { useState } from "react";
import { api, type Box, type State } from "../api";
import { attempt, useStore } from "../state/store";
import { Btn, Choice, Dialog, Row, Toggle, size } from "./ui";

type Same = "newest" | "mine" | "old";
type After = "bin" | "delete" | "leave";

const bin = (os: string) => (os === "windows" ? "Recycle Bin" : "Trash");
const SAME = [{ id: "newest", name: "The newest one wins" }, { id: "mine", name: "The one in OpenClient wins" }];
const after = (os: string) => [{ id: "bin", name: `Move it to the ${bin(os)}` }, { id: "delete", name: "Delete it right away" }, { id: "leave", name: "Leave it there" }];
const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

export function OldApp({ box, onClose }: { box: Box; onClose: () => void }) {
  const { data, progress } = useStore();
  const { os, oldRules } = data!;
  // What was found when this opened. While it's moving, the list changes.
  const [old] = useState(box.old!);
  const removable = old.programs.filter((p) => p.how !== "hand"), has = old.new + old.both > 0;
  const [move, setMove] = useState(has), [off, setOff] = useState<string[]>([]);
  const [same, setSame] = useState<Same>(oldRules.same === "ask" ? "newest" : oldRules.same), [always, setAlways] = useState(false);
  const [folder, setFolder] = useState<After>(oldRules.folder === "ask" ? "bin" : oldRules.folder);
  const [state, setState] = useState<"ask" | "busy" | string[]>("ask");
  const gone = removable.filter((p) => !off.includes(p.id));
  const p = progress[box.id];

  const go = async () => {
    setState("busy");
    // Remember what you chose, so it doesn't ask that again.
    if (move) await attempt(api.beforeRules(always && same !== "old" ? same : oldRules.same, folder));
    const notes = await attempt(api.beforeMove(box.id, move, same, folder, gone.map((x) => x.id)));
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
  return (
    <Dialog wide title={`You already had ${box.name}`} onClose={later} foot={<>
      <Btn onClick={later}>Not now</Btn>
      <Btn kind="main" data-first disabled={!move && !gone.length} onClick={go}>{move ? (gone.length ? "Move and uninstall" : "Move to OpenClient") : "Uninstall"}</Btn>
    </>}>
      <p className="text-dim">It was on this computer before. OpenClient can keep everything together in one folder. Close the old app first.</p>
      <div>
        {has && (
          <Row title="Move its saves and settings" hint={<>{old.folders.map((f) => <span key={f} className="block break-all">{f}</span>)}{files(old.files)}, {size(old.size)}</>}>
            <Toggle label="Move its saves and settings" on={move} onChange={setMove} />
          </Row>
        )}
        {move && old.both > 0 && (
          <Row title={`${files(old.both)} ${old.both === 1 ? "is" : "are"} also in OpenClient, but different`} hint="The other version goes to a folder with backups, so nothing is lost">
            <Choice title="Which one wins?" value={same} options={[...SAME, { id: "old", name: "The old one wins" }]} onPick={(v) => setSame(v as Same)} />
          </Row>
        )}
        {move && old.both > 0 && oldRules.same === "ask" && same !== "old" && (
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
