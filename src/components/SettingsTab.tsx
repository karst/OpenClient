import { useEffect, useState } from "react";
import { api, type Box, type Settings } from "../api";
import { fields } from "../modules/ui";
import { attempt, toast, useStore } from "../state/store";
import { pickFolder } from "./Folders";
import { Btn, Choice, Confirm, Row, size, TextField, Toggle } from "./ui";

function Develop({ box }: { box: Box }) {
  const [busy, setBusy] = useState(false);
  const change = async (on: boolean, repo?: string) => { setBusy(true); await attempt(api.setDevelop(box.id, on, repo)); setBusy(false); };
  if (box.pinned_tag) return <Row title="Develop versions" hint={`This box stays on ${box.pinned_tag}, because its repo was added with that version`}><span className="text-dim">Off</span></Row>;
  return (
    <>
      <Row title="Develop versions" hint={busy ? "Looking for them..." : "Also get betas, snapshots and nightly builds. They're newer, but can break, and saves made in them may not open in the normal version."}>
        <Toggle label="Develop versions" on={box.prerelease} onChange={(on) => !busy && change(on)} />
      </Row>
      {(box.prerelease || box.develop_repo) && <Row title="Develop versions come from" hint="Leave empty to let OpenClient find them"><TextField label="Repo for develop versions" value={box.develop_repo} placeholder={box.source ?? ""} onSave={(r) => change(true, r)} /></Row>}
    </>
  );
}

function Saves({ box }: { box: Box }) {
  const { data } = useStore(), os = data!.os;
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
      <Row title="Back up saves" hint={data!.backup.folder ? "Everything the app makes in its own folder, plus the folders below" : "Starts once you choose a backup folder in the Gear menu"}><Toggle label="Back up saves" on={!box.no_backup} onChange={(on) => attempt(api.edit(box.id, { no_backup: !on }))} /></Row>
      {!box.no_backup && (
        <Row title="Save folders" hint={[...new Set(box.save_folders)].map((f) => <span key={f} className="block break-all">{f}</span>)}>
          {own.map(([name, where]) => <Btn key={name} onClick={() => remove(name)} title={where[os]}>Remove {name}{where[os] ? "" : " (not set on this computer)"}</Btn>)}
          <Btn onClick={add}>Add a folder</Btn>
        </Row>
      )}
    </>
  );
}

export function SettingsTab({ box }: { box: Box }) {
  const s = box.settings, libs = useStore().data!.libraries;
  const synced = !!useStore().data!.backup.folder && !box.no_backup;
  const [opt, setOpt] = useState<Awaited<ReturnType<typeof api.launchOptions>> | null>(null), [ask, setAsk] = useState<"rollback" | "uninstall" | null>(null);
  useEffect(() => { attempt(api.launchOptions(box.id)).then((o) => o && setOpt(o)); }, [box.id, box.installed?.version]);
  const save = (patch: Partial<Settings>) => attempt(api.edit(box.id, { settings: { ...s, ...patch } }));
  const saveEnv = (text: string) => {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.some((l) => l.indexOf("=") < 1)) return toast("Environment variables look like NAME=value, one per line.", true);
    save({ env: Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) });
  };
  if (!box.source) return <p className="text-dim">This box has nothing to install, so there is nothing to set up here.</p>;
  return (
    <>
      <Row title="Update automatically" hint="Installs new versions after each check"><Toggle label="Update automatically" on={s.auto_update} onChange={(auto_update) => save({ auto_update })} /></Row>
      <Develop box={box} />
      <Row title="Download file" hint="OpenClient looks for the same kind of file in every new release">
        <Choice title="Which file should be downloaded?" value={box.file ?? ""} options={box.files.map((a) => ({ id: a.name, name: `${a.name} (${size(a.size)})` }))} onPick={(f) => attempt(api.chooseFile(box.id, f))} />
      </Row>
      {box.installed && <Row title="Stored in" hint={box.folder}>
        {libs.length > 1 ? <Choice title={`Move ${box.name} to`} value={box.library ?? "main"} options={libs.map((l) => ({ id: l.id, name: l.path }))} onPick={(l) => l !== (box.library ?? "main") && attempt(api.move(box.id, l))} /> : <span className="text-sm text-dim">Add locations in the Gear menu to move it</span>}
      </Row>}
      <Row title="Program" hint="What starts when you press Launch">
        <Choice title="Which program should start?" value={s.executable ?? box.installed?.executable ?? ""} options={(opt?.executables ?? []).map((x) => ({ id: x, name: x }))} onPick={(executable) => save({ executable })} />
      </Row>
      {opt && opt.runners.length > 1 && (
        <Row title="Runner" hint="Native is for apps made for this system. Use Proton or Wine for Windows apps.">
          <Choice title="How should it run?" value={s.runner} options={opt.runners} onPick={(runner) => save({ runner })} />
        </Row>
      )}
      <Row title="Launch arguments" hint="Extra options for the program"><TextField label="Launch arguments" value={s.args} placeholder="--fullscreen" onSave={(args) => save({ args })} /></Row>
      <Row title="Environment variables" hint="One per line"><TextField multiline label="Environment variables" value={Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join("\n")} placeholder="NAME=value" onSave={saveEnv} /></Row>
      <Row title="Working folder" hint="Empty means the program's own folder"><TextField label="Working folder" value={s.cwd} onSave={(cwd) => save({ cwd })} /></Row>
      <Saves box={box} />
      {box.previous && <Row title="Other version" hint={`${box.previous.version} is kept on this computer`}><Btn disabled={box.busy || box.running} onClick={() => setAsk("rollback")}>Switch to {box.previous.version}</Btn></Row>}
      {box.installed && <Row title="Uninstall" hint="The box itself stays"><Btn disabled={box.busy || box.running} onClick={() => setAsk("uninstall")}>Uninstall</Btn></Row>}
      {ask === "rollback" && (
        <Confirm title={`Switch to ${box.previous!.version}?`} yes="Switch" onClose={() => setAsk(null)} onYes={() => attempt(api.rollback(box.id))}>
          <p>Your current saves come along. {box.installed?.version} won't be offered as an update again, but newer versions will.</p>
        </Confirm>
      )}
      {ask === "uninstall" && (
        <Confirm title={`Uninstall ${box.name}?`} yes="Uninstall" onClose={() => setAsk(null)} onYes={() => attempt(api.uninstall(box.id))}>
          <p>This also deletes its backup version and any saves it keeps inside its own folder. {synced ? "Your backup keeps a copy of those saves, and they come back when you install it again." : "It can't be undone."}</p>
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
