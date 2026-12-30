import { useEffect, useState } from "react";
import { api, isOwn, type Box, type Item, type Settings } from "../api";
import { fields } from "../modules/ui";
import { attempt, toast, useStore } from "../state/store";
import { AddToSteam, SteamRow } from "./AddToSteam";
import { OldApp, OldSettings } from "./OldApp";
import { pickFolder } from "./Folders";
import { OwnProgram, WholeProgram } from "./OwnApp";
import { RemoveRepo } from "./RemoveRepo";
import { PickCollection } from "./Collection";
import { PickShelf } from "./Shelf";
import { Btn, Choice, Confirm, Dialog, fileName, Row, size, TextField, Toggle } from "./ui";

function Develop({ box }: { box: Box }) {
  const [busy, setBusy] = useState(false);
  const change = async (on: boolean, repo?: string) => { setBusy(true); await attempt(api.setDevelop(box.id, on, repo)); setBusy(false); };
  if (box.feed && !box.feed.develop_url) return null;
  if (box.pinned_tag) return <Row title="Develop versions" hint={`This box stays on ${box.pinned_tag}, because its repo was added with that version`}><span className="text-dim">Off</span></Row>;
  return (
    <>
      <Row title="Develop versions" hint={busy ? "Looking for them..." : "Also get betas, snapshots and nightly builds. They're newer, but can break, and saves made in them may not open in the normal version."}>
        <Toggle label="Develop versions" on={box.prerelease} onChange={(on) => !busy && change(on)} />
      </Row>
      {!box.feed && (box.prerelease || box.develop_repo) && <Row title="Develop versions come from" hint="Leave empty to let OpenClient find them"><TextField label="Repo for develop versions" value={box.develop_repo} placeholder={box.source ?? ""} onSave={(r) => change(true, r)} /></Row>}
    </>
  );
}

/** Every world, park folder and so on, with a switch. */
export function BackupChoice({ box, onClose }: { box: Box; onClose: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => { attempt(api.backupItems(box.id)).then((i) => setItems(i ?? [])); }, [box.id]);
  const total = (items ?? []).filter((i) => i.on !== false).reduce((n, i) => n + i.size, 0);
  const change = async (i: Item, on: boolean) => {
    if (await attempt(api.backupChoose(box.id, i.id, on).then(() => true))) setItems((all) => all!.map((x) => (x.id === i.id ? { ...x, on } : x)));
  };
  return (
    <Dialog wide title={`What to back up from ${box.name}`} onClose={onClose}>
      {!items ? <p className="text-dim">Adding up sizes...</p> : !items.length ? <p className="text-dim">There's nothing yet. It shows up here once the app has saved something.</p> : (
        <>
          <p className="text-dim">Now {size(total)} in total. Turning something off removes it from the backup, for all your computers. Nothing is deleted from the computers themselves.</p>
          <div>{items.map((i) => <Row key={i.id} title={i.title} hint={`${size(i.size)}, ${i.files} file${i.files === 1 ? "" : "s"}${i.on === null ? ". New" : ""}`}><Toggle label={`Back up ${i.title}`} on={i.on !== false} onChange={(on) => change(i, on)} /></Row>)}</div>
        </>
      )}
      <div className="flex justify-end"><Btn data-first onClick={onClose}>Done</Btn></div>
    </Dialog>
  );
}

function OwnFolder({ box }: { box: Box }) {
  const hint = !box.contained ? "It uses its usual folders, like Documents or AppData."
    : box.data_used ? box.data_folder
    : box.last_played ? "This app hasn't put anything in its own folder yet. Some apps always use their usual folders. If so, add them under Save folders."
    : "Settings and saves stay together with the app, instead of in Documents or AppData.";
  return (
    <Row title="Keep files in its own folder" hint={<span className="break-all">{hint}</span>}>
      <Toggle label="Keep files in its own folder" on={box.contained} onChange={(contained) => { attempt(api.edit(box.id, { contained })); toast(`${contained ? "It starts fresh in its own folder." : "It uses its usual folders again."} Files in the other place stay there.`); }} />
    </Row>
  );
}

function Saves({ box }: { box: Box }) {
  const { data } = useStore(), os = data!.os;
  const [choose, setChoose] = useState(false);
  const add = async () => {
    const p = await pickFolder(`Where does ${box.name} keep its saves?`);
    // The last part of the path is the folder's name in the backup, so other computers can recognise it.
    const name = p?.split(/[\\/]/).filter(Boolean).pop();
    if (p && name) attempt(api.edit(box.id, { save_dirs: { ...box.save_dirs, [name]: { ...box.save_dirs[name], [os]: p } } }));
  };
  const remove = (name: string) => { const { [name]: _, ...rest } = box.save_dirs; attempt(api.edit(box.id, { save_dirs: rest })); };
  const own = Object.entries(box.save_dirs);
  return (
    <>
      <Row title="Back up saves" hint={data!.backup.folder ? "You choose what. New things are added by themselves, and large ones ask first" : "Starts once you choose a backup folder in the Gear menu"}>{!box.no_backup && <Btn onClick={() => setChoose(true)}>Choose what</Btn>}<Toggle label="Back up saves" on={!box.no_backup} onChange={(on) => attempt(api.edit(box.id, { no_backup: !on }))} /></Row>
      {!box.no_backup && (
        <Row title="Save folders" hint={box.save_folders.length || !isOwn(box) ? [...new Set(box.save_folders)].map((f) => <span key={f} className="block break-all">{f}</span>) : "None yet. Add the folder where it keeps its saves, or they won't be backed up"}>
          {own.map(([name, where]) => <Btn key={name} onClick={() => remove(name)} title={where[os]}>Remove {name}{where[os] || (os === "linux" && where.windows && box.program_kind === "windows") ? "" : " (not set on this computer)"}</Btn>)}
          <Btn onClick={add}>Add a folder</Btn>
        </Row>
      )}
      {choose && <BackupChoice box={box} onClose={() => setChoose(false)} />}
    </>
  );
}

/** Only matters if you use OpenClient through Steam, like on a Steam Deck. */
function Layout({ box }: { box: Box }) {
  const [busy, setBusy] = useState(false), [steam, setSteam] = useState(false);
  const change = async (on: boolean) => {
    if (on && (await attempt(api.steamHas(box.id))) === "no") return setSteam(true);
    setBusy(true);
    if (await attempt(api.ownLayout(box.id, on).then(() => true)) && on) toast(`Set it up in Steam: open ${box.name} there and press the controller icon`);
    setBusy(false);
  };
  return (
    <Row title="Own controller layout" hint={busy ? "Asking Steam to add it..." : box.own_layout ? "Press Controller at the top to choose its buttons in Steam. OpenClient switches to them while you play. Turn this off to use the buttons of OpenClient again" : "For when you use OpenClient through Steam. Adds this one to your Steam library, so it can have its own buttons"}>
      <Toggle label="Own controller layout" on={box.own_layout} onChange={(on) => { if (!busy) void change(on); }} />
      {steam && <AddToSteam box={box} onClose={() => setSteam(false)} onAdded={() => void change(true)} />}
    </Row>
  );
}

/** Only shows up if this app was on the computer before. */
function Before({ box }: { box: Box }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { attempt(api.beforeLook(box.id)); }, [box.id]);
  return (
    <>
      {box.old && <Row title="Already on this computer" hint={[...box.old.folders, ...box.old.programs.map((p) => p.name)].map((f) => <span key={f} className="block break-all">{f}</span>)}><Btn disabled={box.busy || box.running} onClick={() => setOpen(true)}>Move to OpenClient</Btn></Row>}
      {open && <OldApp box={box} onClose={() => setOpen(false)} />}
    </>
  );
}

export function SettingsTab({ box }: { box: Box }) {
  const s = box.settings, data = useStore().data!, libs = data.libraries;
  const [wipe, setWipe] = useState(false);
  const [opt, setOpt] = useState<Awaited<ReturnType<typeof api.launchOptions>> | null>(null), [ask, setAsk] = useState<"rollback" | "uninstall" | "remove" | null>(null);
  useEffect(() => { attempt(api.launchOptions(box.id)).then((o) => o && setOpt(o)); }, [box.id, box.installed?.version]);
  const save = (patch: Partial<Settings>) => attempt(api.edit(box.id, { settings: { ...s, ...patch } }));
  const saveEnv = (text: string) => {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.some((l) => l.indexOf("=") < 1)) return toast("Environment variables look like NAME=value, one per line.", true);
    save({ env: Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) });
  };
  const shelf = <><Row title="Shelf" hint="Where it stands on your main page"><PickShelf value={box.on_shelf} onPick={(shelf) => attempt(api.edit(box.id, { shelf }))} /></Row><PickCollection box={box} /></>;
  const friends = <Row title="Show friends that you play this" hint="In Discord. And in Steam, if Steam only starts it to show the name. When you play from Steam itself, Steam always shows something"><Toggle label="Show friends that you play this" on={!box.hide_playing} onChange={(on) => attempt(api.edit(box.id, { hide_playing: !on }))} /></Row>;
  if (box.shortcut) return <>
    {shelf}
    {friends}
    <SteamRow box={box} />
    <Layout box={box} />
    <Row title="On your main page" hint="A tile that a module added. Removing it changes nothing in the app itself."><Btn onClick={() => attempt(api.removeShortcut(box.id))}>Remove from main page</Btn></Row>
  </>;
  const runner = opt && opt.runners.length > 1 && (
    <Row title="Runner" hint="Native is for apps made for this system. Use Proton or Wine for Windows apps.">
      <Choice title="How should it run?" value={s.runner} options={opt.runners} onPick={(runner) => save({ runner })} />
    </Row>
  );
  const start = <>
    <Row title="Launch arguments" hint={isOwn(box) ? "Extra options for the program" : "Extra options for the program. {data} becomes the app's own folder"}><TextField label="Launch arguments" value={s.args} placeholder="--fullscreen" onSave={(args) => save({ args })} /></Row>
    <Row title="Environment variables" hint="One per line"><TextField multiline label="Environment variables" value={Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join("\n")} placeholder="NAME=value" onSave={saveEnv} /></Row>
    <Row title="Working folder" hint="Empty means the program's own folder"><TextField label="Working folder" value={s.cwd} onSave={(cwd) => save({ cwd })} /></Row>
    {data.os === "windows" && <Row title="Window in Big Picture" hint="When you start OpenClient from Steam. Without a title bar and edges, and always in front">
      <Choice title="How should its window look in Big Picture?" value={s.window ?? ""} options={[{ id: "", name: "Automatic: games fill the screen" }, { id: "fill", name: "Always fill the screen" }, { id: "leave", name: "Leave it as it is" }]} onPick={(window) => save({ window })} />
    </Row>}
    {friends}
    <SteamRow box={box} />
    <Layout box={box} />
  </>;
  if (isOwn(box)) return <>{shelf}<OwnProgram box={box} />{runner}<Saves box={box} /><WholeProgram box={box} />{start}<Row title="Remove" hint={box.inside ? "Takes it off your main page. The game is in OpenClient's folder, so it asks what to do with it" : "Takes it off your main page. A program that you added stays on your computer"}><Btn disabled={box.running || box.busy} onClick={() => setAsk("remove")}>Remove</Btn></Row>{ask === "remove" && <RemoveRepo id={box.repo_id} title={box.name} mode="local" onClose={() => setAsk(null)} />}</>;
  if (!box.source) return <p className="text-dim">This box has nothing to install, so there is nothing to set up here.</p>;
  return (
    <>
      {shelf}
      <Row title="Update automatically" hint="Installs new versions after each check"><Toggle label="Update automatically" on={s.auto_update} onChange={(auto_update) => save({ auto_update })} /></Row>
      <Develop box={box} />
      <Row title="Download file" hint="OpenClient looks for the same kind of file in every new release">
        <Choice title="Which file should be downloaded?" value={box.file ?? ""} options={box.files.map((a) => ({ id: a.name, name: fileName(a) }))} onPick={(f) => attempt(api.chooseFile(box.id, f))} />
      </Row>
      {box.installed && <Row title="Stored in" hint={box.folder}>
        {libs.length > 1 ? <Choice title={`Move ${box.name} to`} value={box.library ?? "main"} options={libs.map((l) => ({ id: l.id, name: l.path }))} onPick={(l) => l !== (box.library ?? "main") && attempt(api.move(box.id, l))} /> : <span className="text-sm text-dim">Add locations in the Gear menu to move it</span>}
      </Row>}
      <Row title="Program" hint="What starts when you press Launch">
        <Choice title="Which program should start?" value={s.executable ?? box.installed?.executable ?? ""} options={(opt?.executables ?? []).map((x) => ({ id: x, name: x }))} onPick={(executable) => save({ executable })} />
      </Row>
      {runner}
      {start}
      <Before box={box} />
      <OldSettings box={box} />
      <OwnFolder box={box} />
      <Saves box={box} />
      {box.previous && <Row title="Other version" hint={`${box.previous.version} is kept on this computer`}><Btn disabled={box.busy || box.running} onClick={() => setAsk("rollback")}>Switch to {box.previous.version}</Btn></Row>}
      {box.installed && <Row title="Uninstall" hint="The box itself stays"><Btn disabled={box.busy || box.running} onClick={() => { setWipe(false); setAsk("uninstall"); }}>Uninstall</Btn></Row>}
      {ask === "rollback" && (
        <Confirm title={`Switch to ${box.previous!.version}?`} yes="Switch" onClose={() => setAsk(null)} onYes={() => attempt(api.rollback(box.id))}>
          <p>Your current saves come along. {box.installed?.version} won't be offered as an update again, but newer versions will.</p>
        </Confirm>
      )}
      {ask === "uninstall" && (
        <Confirm title={`Uninstall ${box.name}?`} yes="Uninstall" onClose={() => setAsk(null)} onYes={() => attempt(api.uninstall(box.id, wipe))}>
          <p>The program is deleted. Its saves and settings stay, so you can pick up where you left off if you install it again.</p>
          <Row title="Also delete its saves and settings" hint={wipe ? "This can't be undone. What's in your backup stays there." : undefined}><Toggle label="Also delete its saves and settings" on={wipe} onChange={setWipe} /></Row>
        </Confirm>
      )}
    </>
  );
}

/** Builds a settings form from the module's settings_schema. */
export function ModuleSettings({ box }: { box: Box }) {
  const m = box.module!, list = fields(m.def.settings_schema);
  const save = (key: string, value: unknown) => attempt(api.edit(box.id, { module_settings: { ...m.settings, [key]: value } }));
  return list.map((f) => {
    const v = m.settings[f.key] ?? f.fallback;
    return (
      <Row key={f.key} title={f.title} hint={f.description}>
        {f.type === "boolean" ? <Toggle label={f.title} on={v === true} onChange={(on) => save(f.key, on)} />
          : f.options.length ? <Choice title={f.title} value={String(v ?? "")} options={f.options.map((o) => ({ id: o, name: o }))} onPick={(o) => save(f.key, f.type === "number" ? Number(o) : o)} />
          : <TextField label={f.title} value={String(v ?? "")} onSave={(t) => (f.type === "number" && !Number.isFinite(Number(t)) ? toast(`${f.title} must be a number.`, true) : save(f.key, f.type === "number" ? Number(t) : t))} />}
      </Row>
    );
  });
}
