// Programs that you added yourself, from this computer. OpenClient starts them and backs up their saves.
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type Box, type ProgramInfo, type ShelfId, type State } from "../api";
import { programName, when } from "../format";
import { attempt, toast, useStore } from "../state/store";
import { pickFolder } from "./Folders";
import { PickShelf } from "./Shelf";
import { Btn, Confirm, Dialog, Row, size, TextField, Toggle } from "./ui";

/** Opens the system's file picker. */
export async function pickProgram(title: string, os: string): Promise<string | null> {
  const p = await attempt(open({ multiple: false, title, filters: os === "windows" ? [{ name: "Programs", extensions: ["exe", "bat", "cmd"] }] : undefined }));
  return typeof p === "string" ? p : null;
}

/** Says where a program from your backup is on this computer. */
export async function locate(box: { id: string; name: string }, os: string) {
  const p = await pickProgram(`Where is ${box.name} on this computer?`, os);
  return !!p && !!(await attempt(api.ownLocate(box.id, p).then(() => true)));
}

/** Is there a copy of the whole program in the backup, for this system? */
export const copyOf = (box: Box, os: string) => (box.programs[os]?.value.device ? box.programs[os].value : null);

export function AddOwn({ data }: { data: State }) {
  const [path, setPath] = useState<string | null>(null), [name, setName] = useState(""), [shelf, setShelf] = useState<ShelfId>("games"), [saves, setSaves] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const start = async () => {
    const p = await pickProgram("Which program do you want to add?", data.os);
    if (p) { setPath(p); setName(programName(p)); setSaves(null); }
  };
  const add = async () => {
    setBusy(true);
    if (await attempt(api.ownAdd(path!, name, shelf, saves))) { toast(`Added ${name}. It's on your main page.`); setPath(null); }
    setBusy(false);
  };
  return (
    <>
      <Row title="An app from this computer" hint="For games and programs that aren't on a Git site. You start them from OpenClient, and their saves go in your backup"><Btn onClick={start}>Choose a program</Btn></Row>
      {path && (
        <Dialog title="Add this app?" onClose={() => setPath(null)} foot={<>
          <Btn onClick={() => setPath(null)}>Cancel</Btn>
          <Btn kind="main" data-first disabled={busy || !name.trim()} onClick={add}>{busy ? "Adding..." : "Add"}</Btn>
        </>}>
          <div>
            <Row title="Program" hint={<span className="break-all">{path}</span>}><Btn onClick={start}>Choose another</Btn></Row>
            <Row title="Name" hint="Use the same name on all your computers. That's how they know it's the same app"><TextField label="Name" value={name} onSave={setName} /></Row>
            <Row title="What is it?"><PickShelf value={shelf} onPick={setShelf} /></Row>
            <Row title="Save folder" hint={saves ? <span className="break-all">{saves}</span> : "Where does it keep its saves or settings? Without this, only its play time and artwork are backed up. You can also do this later"}>
              {saves && <Btn onClick={() => setSaves(null)}>Clear</Btn>}
              <Btn onClick={async () => { const p = await pickFolder(`Where does ${name} keep its saves?`); if (p) setSaves(p); }}>{saves ? "Change" : "Choose a folder"}</Btn>
            </Row>
          </div>
          <p className="text-sm text-dim">The program stays where it is. OpenClient doesn't update it, because it can't know where new versions come from.</p>
        </Dialog>
      )}
    </>
  );
}

/** Where the program is, in the settings of its tile. */
export function OwnProgram({ box }: { box: Box }) {
  const os = useStore().data!.os;
  if (box.installed && !box.program) return <Row title="Program" hint={<span className="break-all">This is the copy from your backup, in {box.folder}</span>}><span className="text-sm text-dim">Remove the tile to delete it</span></Row>;
  return (
    <Row title="Program" hint={<span className="break-all">{box.program ?? "Not on this computer yet"}</span>}>
      <Btn kind={box.program ? "" : "main"} disabled={box.running || box.busy} onClick={async () => { if (await locate(box, os)) toast("Saved"); }}>{box.program ? "Change" : "Choose the program"}</Btn>
    </Row>
  );
}

/** The switch to back up the program itself, and not only its saves. */
export function WholeProgram({ box }: { box: Box }) {
  const { data } = useStore();
  const [info, setInfo] = useState<ProgramInfo | null>(null), [ask, setAsk] = useState(false);
  const copying = box.copying.includes("program");
  const look = () => attempt(api.programInfo(box.id)).then((i) => i && setInfo(i));
  useEffect(() => { void look(); }, [box.id, box.program, box.keeps_program, copying, data!.backup.folder]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!box.program || !info) return null;
  const { copy } = info, on = box.keeps_program !== null;
  const folder = async () => { const p = await pickFolder(`Which folder is all of ${box.name}?`); if (p && (await attempt(api.programFolder(box.id, p).then(() => true)))) await look(); };
  const hint = copying ? "Copying now. You can keep using OpenClient"
    : info.problem ? info.problem
    : on && copy?.mine ? `${size(copy.size)} in your backup, from ${when(copy.time).toLowerCase()}. A new copy is made when the program changes`
    : on ? "The copy isn't in your backup yet"
    : copy ? `${copy.by} keeps a copy of ${size(copy.size)}. Turn this on to use the program from this computer instead`
    : !info.backup ? "Choose a backup folder in the Gear menu first"
    : `Off: only its saves are backed up. The whole program is ${size(info.size!)}`;
  return (
    <>
      <Row title="Back up the whole program" hint={hint}>
        {on && !copying && <Btn disabled={box.running} onClick={() => attempt(api.programSave(box.id))}>Copy again</Btn>}
        {(on || (info.backup && !info.problem)) && <Toggle label="Back up the whole program" on={on} onChange={(yes) => (yes ? setAsk(true) : !copying && attempt(api.programKeep(box.id, false)))} />}
      </Row>
      {!on && info.folder && <Row title="Folder of the program" hint={<span className="break-all">{info.folder}</span>}><Btn onClick={folder}>Change</Btn></Row>}
      {ask && (
        <Confirm title={`Back up all of ${box.name}?`} yes="Back it up" onClose={() => setAsk(false)} onYes={() => attempt(api.programKeep(box.id, true))}>
          <p>This copies {info.files} file{info.files === 1 ? "" : "s"} ({size(info.size!)}) from {info.folder} to your backup. That takes the same space in your cloud, or a bit less.</p>
          <p>A program that needed an installer may not start on another computer. Its saves come along either way.</p>
          <p>Only do this with programs you may copy, and don't share the backup with others.</p>
        </Confirm>
      )}
    </>
  );
}
