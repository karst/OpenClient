// Programs that you added yourself, from this computer. OpenClient starts them and backs up their saves.
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type Box, type Disc, type ProgramInfo, type ShelfId, type State } from "../api";
import { programName, when } from "../format";
import { attempt, toast, useStore } from "../state/store";
import { pickFolder } from "./Folders";
import { PickShelf } from "./Shelf";
import { AddToSteam } from "./AddToSteam";
import { Bar, Btn, Confirm, Dialog, Row, size, TextField, Toggle } from "./ui";

/** Opens the system's file picker. */
export async function pickProgram(title: string, os: string, defaultPath?: string): Promise<string | null> {
  const p = await attempt(open({ multiple: false, title, defaultPath, filters: os === "windows" ? [{ name: "Programs", extensions: ["exe", "bat", "cmd", "swf"] }] : undefined }));
  return typeof p === "string" ? p : null;
}

/** Says where a program from your backup is on this computer. */
export async function locate(box: { id: string; name: string }, os: string) {
  const p = await pickProgram(`Where is ${box.name} on this computer?`, os);
  return !!p && !!(await attempt(api.ownLocate(box.id, p).then(() => true)));
}


type Look = { kind: Box["program_kind"]; folder: string | null; broad: boolean };
/** Where a game from a disc came from. `folder` is the unpacked disc. */
type FromDisc = { name: string; folder: string };
const within = (p: string, dir: string) => p.replaceAll("\\", "/").startsWith(`${dir.replaceAll("\\", "/")}/`);

/** Asks everything about a game or app that you already have, and then does it all. */
function AddGame({ data, first, disc, onClose, onSteam }: { data: State; first: string; disc?: FromDisc; onClose: (added: boolean) => void; onSteam: (id: string) => void }) {
  const [path, setPath] = useState(first), [name, setName] = useState(disc?.name ?? programName(first)), [shelf, setShelf] = useState<ShelfId>("games"), [saves, setSaves] = useState<string | null>(null);
  const [look, setLook] = useState<Look | null>(null), [move, setMove] = useState(false), [keep, setKeep] = useState(false), [steam, setSteam] = useState(false), [whole, setWhole] = useState(false), [busy, setBusy] = useState("");
  // Straight from the disc's files? Those are in a temporary place, so they have to move.
  const loose = !!disc && within(path, disc.folder);
  useEffect(() => {
    let on = true;
    setLook(null);
    setWhole(false);
    attempt(api.ownLook(path)).then((l) => { if (on && l) setLook(loose ? { ...l, folder: disc!.folder, broad: false } : l); });
    return () => { on = false; };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const flash = look?.kind === "flash", one = flash && !whole, fits = !!look && (one || !look.broad);
  // A game that was installed from a disc on Linux is already in OpenClient's folder.
  const canMove = !loose && !(disc && data.os === "linux"), moves = loose || (move && fits && canMove);
  const again = async () => { const p = await pickProgram("Which game or app do you want to add?", data.os); if (p) { setPath(p); if (!disc) setName(programName(p)); setSaves(null); } };
  const add = async () => {
    setBusy("Adding...");
    const id = await attempt(api.ownAdd(path, name, shelf, saves));
    if (!id) return setBusy("");
    // It's there now. If one of the next steps fails, it says why, and you can do that step later in its Settings.
    const step = (what: string, work: Promise<unknown>) => { setBusy(what); return work.then((r) => ({ r }), (e) => { toast(String(e), true); return null; }); };
    let ok = true, remark = "";
    if (look?.folder && !look.broad && !one) ok = !!(await step("Adding...", api.programFolder(id, look.folder)));
    if (ok && moves) { const r = await step("Moving...", api.ownMoveIn(id)); ok = !!r; remark = (r?.r as string | null) ?? ""; }
    if (ok && keep) ok = !!(await step("Starting the backup...", api.programKeep(id, true)));
    if (steam && data.os !== "windows") ok = !!(await step("Asking Steam...", api.addToSteam(id, false))) && ok;
    if (remark) toast(remark, true); else if (ok) toast(`Added ${name}. It's on your main page.`);
    onClose(true);
    if (steam && data.os === "windows") onSteam(id);
  };
  return (
    <Dialog wide title="Add this game or app?" onClose={() => !busy && onClose(false)} foot={<>
      <Btn disabled={!!busy} onClick={() => onClose(false)}>Cancel</Btn>
      <Btn kind="main" data-first disabled={!!busy || !look || !name.trim()} onClick={add}>{busy || "Add"}</Btn>
    </>}>
      <div>
        <Row title={flash ? "Flash game" : "Program"} hint={<span className="break-all">{path}</span>}>{!disc && <Btn onClick={again}>Choose another</Btn>}</Row>
        <Row title="Name" hint="Use the same name on all your computers. That's how they know it's the same one">{disc ? <span>{name}</span> : <TextField label="Name" value={name} onSave={setName} />}</Row>
        <Row title="What is it?"><PickShelf value={shelf} onPick={setShelf} /></Row>
        {flash && !look.broad && <Row title="It needs the files around it" hint="Only for a Flash game of more than one file. Then the whole folder belongs to it"><Toggle label="It needs the files around it" on={whole} onChange={setWhole} /></Row>}
        {!one && look && !loose && <Row title="Folder of the whole game" hint={<span className="break-all">{look.folder}{look.broad && <span className="block text-warn">There are other things in this folder too. Put the game in a folder of its own first if you want to move it or back it up as a whole.</span>}</span>}>
          <Btn onClick={async () => { const p = await pickFolder(`Which folder is all of ${name}?`); if (!p) return; if (within(path, p)) setLook({ ...look, folder: p, broad: false }); else toast("The program isn't in that folder.", true); }}>Change</Btn>
        </Row>}
        {!flash && <Row title="Save folder" hint={saves ? <span className="break-all">{saves}</span> : "Where does it keep its saves or settings? Without this, they may not be backed up. You can also do this later"}>
          {saves && <Btn onClick={() => setSaves(null)}>Clear</Btn>}
          <Btn onClick={async () => { const p = await pickFolder(`Where does ${name} keep its saves?`); if (p) setSaves(p); }}>{saves ? "Change" : "Choose a folder"}</Btn>
        </Row>}
        {canMove && fits && <Row title="Move it to the OpenClient folder" hint={flash ? "The original is only deleted once it arrived safely" : "The original is only deleted once everything arrived safely. A game that had an installer may not start after moving, but you can move it back"}><Toggle label="Move it to the OpenClient folder" on={move} onChange={setMove} /></Row>}
        {fits && <Row title="Back up the whole game" hint={data.backup.folder ? "Then you can download it on your other devices. Only for games that you may copy, and don't share your backup" : "Choose a place for your backup first, in Settings > Backup"}>{data.backup.folder && <Toggle label="Back up the whole game" on={keep} onChange={setKeep} />}</Row>}
        {data.steam.found && data.os !== "macos" && <Row title="Add to Steam" hint={data.os === "windows" ? "As a non-Steam game that starts through OpenClient. Steam has to restart for that, and asks first" : "As a non-Steam game that starts through OpenClient. Steam has to be open"}><Toggle label="Add to Steam" on={steam} onChange={setSteam} /></Row>}
      </div>
      {flash && <p className="text-sm text-dim">OpenClient plays this with Ruffle, a safe and open-source Flash player, and gets that by itself. The game can't reach the internet{whole ? "" : " or your other files"}.</p>}
      {look?.kind === "windows" && data.os === "linux" && <p className="text-sm text-dim">This is a Windows program. It starts with Proton or Wine.</p>}
    </Dialog>
  );
}

/** Unpacks a disc, runs its installer, and then adds the game like any other. */
function AddDisc({ data, path, onClose, onSteam }: { data: State; path: string; onClose: () => void; onSteam: (id: string) => void }) {
  const { progress } = useStore();
  const [name, setName] = useState(programName(path)), [disc, setDisc] = useState<Disc | null>(null), [busy, setBusy] = useState(""), [game, setGame] = useState<string | null>(null), [ran, setRan] = useState(false);
  const read = async () => { setBusy("Unpacking..."); setDisc((await attempt(api.discOpen(name, path))) ?? null); setBusy(""); };
  const run = async (p: string) => { setBusy("Waiting until the installer closes..."); if (await attempt(api.discRun(name, p).then(() => true))) setRan(true); setBusy(""); };
  const close = async () => { if (disc) await attempt(api.discClose(name)); onClose(); };
  const choose = async (at?: string) => { const p = await pickProgram(`Which program starts ${name}?`, data.os, at); if (p) setGame(p); };
  if (game && disc) return <AddGame data={data} first={game} disc={{ name, folder: disc.folder }} onSteam={onSteam} onClose={(added) => { if (added) void close(); else setGame(null); }} />;
  return (
    <Dialog key={disc ? (ran ? "ran" : "run") : "open"} title={disc ? `Install ${name}` : "A game on a disc image"} onClose={() => !busy && close()} foot={<>
      <Btn disabled={!!busy} onClick={close}>Cancel</Btn>
      {!disc ? <Btn kind="main" data-first disabled={!!busy || !name.trim()} onClick={read}>{busy || "Open the disc"}</Btn>
        : <Btn data-first={ran || undefined} kind={ran ? "main" : ""} disabled={!!busy} onClick={() => choose(disc.installed ?? undefined)}>It's installed. Choose the game</Btn>}
    </>}>
      {!disc ? <>
        <div>
          <Row title="Disc" hint={<span className="break-all">{path}</span>}><span /></Row>
          <Row title="Name of the game" hint="Use the same name on all your computers"><TextField label="Name of the game" value={name} onSave={setName} /></Row>
        </div>
        {busy ? <Bar p={progress.disc} /> : <p className="text-sm text-dim">OpenClient unpacks the disc into a temporary folder. The disc image itself stays where it is. Games that check for their real disc won't start this way.</p>}
      </> : <>
        <p className="text-dim">{ran ? "Is the game installed? Then choose its program below. OpenClient deletes the unpacked disc afterwards." : "Run the installer first, and remember where it puts the game. Then choose the game itself."}</p>
        {busy && <p role="status">{busy}</p>}
        <div>
          {disc.programs.slice(0, 12).map((p, i) => <Row key={p.path} title={p.path} hint={p.setup ? "Looks like the installer" : undefined}>
            <Btn data-first={(i === 0 && !ran) || undefined} kind={p.setup && !ran ? "main" : ""} disabled={!!busy} onClick={() => run(p.path)}>Run</Btn>
          </Row>)}
          {!disc.programs.length && <p className="text-warn">There's no Windows program on this disc.</p>}
          <Row title="It doesn't need an installer" hint="Some games start straight from the disc. OpenClient then keeps the disc's files"><Btn disabled={!!busy} onClick={() => choose(disc.folder)}>Choose the game</Btn></Row>
        </div>
      </>}
    </Dialog>
  );
}

export function AddOwn({ data }: { data: State }) {
  const [path, setPath] = useState<string | null>(null), [disc, setDisc] = useState<string | null>(null), [steam, setSteam] = useState<string | null>(null);
  const pickDisc = async () => { const p = await attempt(open({ multiple: false, title: "Which disc do you want to open?", filters: [{ name: "Disc images", extensions: ["iso", "cue", "bin", "img", "mdf"] }] })); if (typeof p === "string") setDisc(p); };
  const added = data.boxes.find((b) => b.id === steam);
  return (
    <>
      <Row title="A game or app from this computer" hint="Also old games and Flash games (.swf) that you kept. You start them from OpenClient, and their saves go in your backup"><Btn onClick={async () => { const p = await pickProgram("Which game or app do you want to add?", data.os); if (p) setPath(p); }}>Choose a program</Btn></Row>
      {data.os !== "macos" && <Row title="A game on a disc image" hint="An .iso, or a .cue with its .bin. For Windows games"><Btn onClick={pickDisc}>Choose a disc</Btn></Row>}
      {path && <AddGame data={data} first={path} onClose={() => setPath(null)} onSteam={setSteam} />}
      {disc && <AddDisc data={data} path={disc} onClose={() => setDisc(null)} onSteam={setSteam} />}
      {added && <AddToSteam box={added} onClose={() => setSteam(null)} />}
    </>
  );
}

/** Where the program is, in the settings of its tile. */
export function OwnProgram({ box }: { box: Box }) {
  const os = useStore().data!.os, still = box.running || box.busy || box.copying.includes("program");
  const [ask, setAsk] = useState<"in" | "free" | null>(null);
  const moveIn = async () => { const r = await attempt(api.ownMoveIn(box.id).then((note) => ({ note }))); if (r) toast(r.note ?? `${box.name} is in OpenClient's folder now`, !!r.note); };
  if (box.inside && !box.program) return (
    <>
      <Row title="Program" hint={<span className="break-all">{box.moved_in ? "In OpenClient's folder" : "A copy from your backup"}, in {box.folder}</span>}>
        <Btn disabled={still} onClick={async () => { const p = await pickFolder(`Where should the folder of ${box.name} go?`); const at = p && (await attempt(api.ownMoveOut(box.id, p))); if (at) toast(`${box.name} is in ${at} now`); }}>Move it out</Btn>
        {box.copy_here && <Btn disabled={still} onClick={() => setAsk("free")}>Delete from this computer</Btn>}
      </Row>
      {ask === "free" && <Confirm title={`Delete ${box.name} from this computer?`} yes="Delete" onClose={() => setAsk(null)} onYes={() => attempt(api.uninstall(box.id, false))}>
        <p>The tile, your play time and the copy in your backup stay. You can download the game again when you want to play.</p>
        <p>Saves in the folders that you chose are backed up first. Anything else in the game's own folder is only as new as the copy in your backup.</p>
      </Confirm>}
    </>
  );
  return (
    <Row title="Program" hint={<span className="break-all">{box.program ?? "Not on this computer yet"}</span>}>
      <Btn kind={box.program ? "" : "main"} disabled={still} onClick={async () => { if (await locate(box, os)) toast("Saved"); }}>{box.program ? "Change" : "Choose the program"}</Btn>
      {box.program && !box.inside && <Btn disabled={still} onClick={() => setAsk("in")}>Move to OpenClient</Btn>}
      {ask === "in" && <Confirm title={`Move ${box.name} to the OpenClient folder?`} yes="Move" onClose={() => setAsk(null)} onYes={moveIn}>
        <p>The original is only deleted once everything arrived safely. To another drive this can take a while.</p>
        <p>A game that had an installer may not start after moving. You can always move it out again.</p>
      </Confirm>}
    </Row>
  );
}

/** The switch to back up the program itself, and not only its saves. */
export function WholeProgram({ box }: { box: Box }) {
  const { data } = useStore();
  const [info, setInfo] = useState<ProgramInfo | null>(null), [ask, setAsk] = useState(false);
  const copying = box.copying.includes("program");
  const look = () => attempt(api.programInfo(box.id)).then((i) => i && setInfo(i));
  useEffect(() => { void look(); }, [box.id, box.program, box.moved_in, box.keeps_program, copying, data!.backup.folder]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!(box.program || box.moved_in) || !info) return null;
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
      {!on && box.program && info.folder && <Row title="Folder of the program" hint={<span className="break-all">{info.folder}</span>}><Btn onClick={folder}>Change</Btn></Row>}
      {ask && (
        <Confirm title={`Back up all of ${box.name}?`} yes="Back it up" onClose={() => setAsk(false)} onYes={() => attempt(api.programKeep(box.id, true))}>
          <p>This copies {info.files} file{info.files === 1 ? "" : "s"} ({size(info.size!)}) from {info.folder} to your backup. That takes the same space in your cloud, or a bit less.</p>
          <p>A Windows game also works on your Steam Deck, with Proton. One that needed an installer may not start on another computer. Its saves come along either way.</p>
          <p>Only do this with programs you may copy, and don't share the backup with others.</p>
        </Confirm>
      )}
    </>
  );
}
