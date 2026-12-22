// The Backup tab, and the screen that restores a backup on a new computer.
import { useEffect, useState } from "react";
import { api, type Backup, type State } from "../api";
import { playtime } from "../format";
import { attempt, toast, useStore } from "../state/store";
import { addLocation, pickFolder } from "./Folders";
import { BackupChoice } from "./SettingsTab";
import { Btn, Choice, Confirm, Dialog, Row, size, Toggle } from "./ui";

export function BackupTab({ data }: { data: State }) {
  const { syncing } = useStore();
  const [setup, setSetup] = useState(false), [stop, setStop] = useState(false);
  const [choose, setChoose] = useState<string | null>(null), chosen = data.boxes.find((b) => b.id === choose);
  const { folder, last } = data.backup;
  if (!folder) {
    return (
      <>
        <p className="mb-3 text-dim">Keeps your saves, play time, settings and list of repositories in a folder that you choose. Pick one inside Google Drive or Dropbox, or on your NAS, and your other computers can use it too.</p>
        <p className="mb-4 text-dim">Games, mods and other things you can download again are left out. API keys are too.</p>
        <Btn kind="main" onClick={() => setSetup(true)}>Set up or restore</Btn>
        {setup && <SetupBackup onClose={() => setSetup(false)} />}
      </>
    );
  }
  const status = syncing ? "Syncing..." : !last ? "Not synced yet"
    : last.error ? <span className="text-bad">{last.error}</span>
    : `Synced ${new Date(last.time * 1000).toLocaleString()}${last.waiting ? `. ${last.waiting} files are still on their way from your cloud app` : ""}`;
  return (
    <>
      <Row title={folder} hint={status}>
        <Btn kind="main" disabled={syncing} onClick={() => attempt(api.backupNow())}>{syncing ? "Syncing..." : "Sync now"}</Btn>
        <Btn onClick={() => setStop(true)}>Stop</Btn>
      </Row>
      <Row title="Ask about new things larger than" hint="Smaller ones are added by themselves">
        <Choice title="From what size should OpenClient ask first?" value={String(data.backupLimit)} options={[[50, "50 MB"], [100, "100 MB"], [250, "250 MB"], [500, "500 MB"], [1000, "1 GB"], [5000, "5 GB"], [0, "Never ask"]].map(([id, name]) => ({ id: String(id), name: String(name) }))} onPick={(v) => attempt(api.backupLimit(Number(v)))} />
      </Row>
      <p className="mt-5 mb-1 font-bold">What to back up</p>
      {data.boxes.filter((b) => b.installed).map((b) => (
        <Row key={b.id} title={b.name} hint={b.no_backup ? "Off" : undefined}>
          {!b.no_backup && <Btn onClick={() => setChoose(b.id)}>Choose</Btn>}
          <Toggle label={`Back up ${b.name}`} on={!b.no_backup} onChange={(on) => attempt(api.edit(b.id, { no_backup: !on }))} />
        </Row>
      ))}
      {chosen && <BackupChoice box={chosen} onClose={() => setChoose(null)} />}
      <p className="mt-3 text-sm text-dim">OpenClient syncs when it starts, before and after you play, and every 15 minutes. Your cloud app then uploads the folder.</p>
      {!!last?.conflicts?.length && <Details title="Changed on two computers. The newest was kept, the other is in save-backups in OpenClient's data folder" items={last.conflicts} />}
      {!!last?.skipped?.length && <Details title="Not in the backup, because they look like game files or gave an error" items={last.skipped} />}
      {stop && (
        <Confirm title="Stop syncing?" yes="Stop" onClose={() => setStop(false)} onYes={() => attempt(api.backupSet(null))}>
          <p>This computer stops using the backup. The backup itself and your saves stay as they are.</p>
        </Confirm>
      )}
    </>
  );
}

function Details({ title, items }: { title: string; items: string[] }) {
  return <div className="mt-5"><b>{title}</b><ul className="mt-1 text-sm break-all text-dim">{items.slice(0, 20).map((x, i) => <li key={i}>{x}</li>)}{items.length > 20 && <li>and {items.length - 20} more</li>}</ul></div>;
}

export function SetupBackup({ onClose }: { onClose: () => void }) {
  const data = useStore().data!;
  const [places, setPlaces] = useState<{ name: string; path: string }[]>([]), [folder, setFolder] = useState(""), [found, setFound] = useState<Backup | null>(null);
  const [apps, setApps] = useState<{ id: string; name: string; direct: boolean }[]>([]), [busy, setBusy] = useState("");
  useEffect(() => {
    // Keep looking: after installing and signing in, your cloud folder appears here by itself.
    const look = () => api.cloudFolders().then(setPlaces, () => {});
    look();
    const t = setInterval(look, 4000);
    api.cloudApps().then(setApps, () => {});
    return () => clearInterval(t);
  }, []);
  const install = async (id: string, name: string) => {
    setBusy(id);
    if (await attempt(api.cloudInstall(id).then(() => true))) toast(`${name} is installed. Open it and sign in, and its folder appears here.`);
    setBusy("");
  };
  const use = async (path: string | null) => {
    if (!path) return;
    const b = await attempt(api.backupInspect(path));
    if (b) { setFolder(path); setFound(b); }
  };
  if (found?.found) return <Restore folder={folder} backup={found} onClose={onClose} />;
  return (
    <Dialog title="Where is your backup, or where should it go?" onClose={onClose}>
      {found && (
        <>
          <p>There's no OpenClient backup in <b className="break-all">{folder}</b> yet.</p>
          <div className="flex flex-wrap gap-3">
            <Btn kind="main" data-first onClick={async () => { onClose(); if (await attempt(api.backupSet(folder).then(() => true))) toast("Backup started"); }}>Start a new backup here</Btn>
          </div>
          <p className="text-dim">Or choose another folder:</p>
        </>
      )}
      {places.map((p) => <Row key={p.path} title={p.name} hint={p.path}><Btn onClick={() => use(p.path)}>Use this</Btn></Row>)}
      <Row title="Another folder" hint="For example on your NAS"><Btn onClick={async () => use(await pickFolder("Choose the backup folder"))}>Choose folder</Btn></Row>
      <div className="mt-2">
        <h3 className="font-bold">Get a cloud app</h3>
        <p className="mb-1 text-sm text-dim">It turns your cloud storage into a normal folder, and does the uploading. Install one, sign in, and its folder appears above.{data.os === "linux" ? " Google Drive and OneDrive have no official app for Linux." : ""}</p>
        {apps.filter((a) => !places.some((p) => p.name === a.name)).map((a) => (
          <Row key={a.id} title={a.name}>
            {a.direct && <Btn disabled={!!busy} onClick={() => install(a.id, a.name)}>{busy === a.id ? "Installing..." : "Install"}</Btn>}
            <Btn onClick={() => attempt(api.cloudPage(a.id))}>Download page</Btn>
          </Row>
        ))}
      </div>
    </Dialog>
  );
}

const SKIP = "-";

/** Shows what's in the backup, and asks per app where it should go. */
function Restore({ folder, backup, onClose }: { folder: string; backup: Backup; onClose: () => void }) {
  const data = useStore().data!;
  const apps = backup.apps ?? [];
  const [where, setWhere] = useState<Record<string, string>>({}), [job, setJob] = useState("");
  const isHere = (id: string) => !!data.boxes.find((b) => b.id === id)?.installed;
  const choice = (a: (typeof apps)[number]) => where[a.id] ?? (a.installed ? data.libraryDefault : SKIP);
  const options = [{ id: SKIP, name: "Don't install" }, ...data.libraries.map((l) => ({ id: l.id, name: l.path }))];
  const run = async () => {
    setJob("Reading your backup...");
    if (!(await attempt(api.backupSet(folder).then(() => true)))) return setJob("");
    const list = apps.filter((a) => !isHere(a.id) && choice(a) !== SKIP);
    const failed: string[] = [];
    for (const [i, a] of list.entries()) {
      setJob(`Installing ${a.name} (${i + 1} of ${list.length})...`);
      await api.install(a.id, choice(a)).catch((e) => failed.push(`${a.name}: ${e}`));
    }
    if (failed.length) toast(failed.join("\n"), true); else toast("Your backup is back");
    onClose();
  };
  return (
    <Dialog wide title="Restore your backup" onClose={() => !job && onClose()}>
      <p className="text-dim">Made by {backup.devices?.map((d) => d.name).join(", ")}. It holds {backup.repos} repositories and {apps.reduce((n, a) => n + a.saves, 0)} save files. Choose where each app should go. Its saves follow by themselves.</p>
      <div>
        {apps.map((a) => (
          <Row key={a.id} title={a.name} hint={`${playtime(a.playtime)}, ${a.saves ? `${a.saves} save files (${size(a.size)})` : "no saves"}`}>
            {isHere(a.id) ? <span className="text-dim">Already installed</span> : <Choice title={`Where should ${a.name} go?`} value={choice(a)} options={options} onPick={(id) => setWhere((w) => ({ ...w, [a.id]: id }))} />}
          </Row>
        ))}
      </div>
      <p className="text-sm text-dim">Modules start turned off. You approve them once on each computer, in the Modules tab of the settings.</p>
      <div className="flex flex-wrap justify-end gap-3">
        {!job && <Btn onClick={addLocation}>Add a location</Btn>}
        {!job && <Btn onClick={onClose}>Cancel</Btn>}
        <Btn kind="main" data-first disabled={!!job} onClick={run}>{job || "Restore"}</Btn>
      </div>
    </Dialog>
  );
}
