// The Storage tab, and choosing where an app goes.
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, origin, type Box, type State } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { OldRules } from "./OldApp";
import { Btn, Confirm, Dialog, Row } from "./ui";

/** Opens the system's folder picker. */
export async function pickFolder(title: string): Promise<string | null> {
  const p = await attempt(open({ directory: true, multiple: false, title }));
  return typeof p === "string" ? p : null;
}

export async function addLocation() {
  const p = await pickFolder("Where should OpenClient make an OpenClientApps folder?");
  if (p && (await attempt(api.libraryAdd(p).then(() => true)))) toast("Location added");
}

const openWord = (os: string) => (os === "windows" ? "Open in Explorer" : os === "macos" ? "Open in Finder" : "Open folder");

/** Where the files of an app are, for when you need them in another program. */
export function FoldersTab({ box }: { box: Box }) {
  const os = useStore().data!.os, [all, setAll] = useState<Awaited<ReturnType<typeof api.folders>> | null>(null);
  useEffect(() => { attempt(api.folders(box.id)).then((f) => setAll(f ?? [])); }, [box.id, box.installed?.version, box.folder, box.running]);
  if (!all) return <p className="text-dim">Looking...</p>;
  if (!all.length) return <p className="text-dim">There are no files of this app on this computer yet.</p>;
  return all.map((f) => (
    <Row key={f.path} title={f.title} hint={<>{f.hint && <span className="block">{f.hint}</span>}<span className="block break-all select-text">{f.path}</span></>}>
      <Btn onClick={() => navigator.clipboard.writeText(f.path).then(() => toast("Path copied"), () => toast("Couldn't copy the path", true))}>Copy path</Btn>
      <Btn onClick={() => attempt(api.openFolder(box.id, f.path))}>{openWord(os)}</Btn>
    </Row>
  ));
}

/** Settings, covers and so on. Not the apps, those have their own locations. */
function Home({ data }: { data: State }) {
  const { path, usual } = data.home;
  // `to` null = the usual folder. `existing`: OpenClient was there before.
  const [ask, setAsk] = useState<{ to: string | null; existing: boolean } | null>(null), [busy, setBusy] = useState(false);
  const go = async (to: string | null, existing: boolean) => {
    setBusy(true);
    if ((await attempt(api.moveHome(to, existing))) === false) setAsk({ to, existing: true });
    setBusy(false);
  };
  const choose = async () => { const to = await pickFolder("Where should OpenClient make an OpenClientData folder?"); if (to) setAsk({ to, existing: false }); };
  const where = ask?.to ?? "the usual folder of your system";
  return (
    <>
      <h3 className="mt-8 mb-1 text-lg font-bold">OpenClient's own files</h3>
      <p className="mb-2 text-dim">Your settings, covers and list of apps. If you back up to Google Drive, also a copy of that backup.</p>
      <Row title={path} hint={busy ? "Copying..." : usual ? "The usual folder of your system" : "A folder you chose"}>
        <Btn onClick={() => attempt(api.openFolder(null, path))}>{openWord(data.os)}</Btn>
        {!usual && <Btn disabled={busy} onClick={() => setAsk({ to: null, existing: false })}>Use the usual folder</Btn>}
        <Btn disabled={busy} onClick={choose}>Move</Btn>
      </Row>
      {ask && (ask.existing ? (
        <Confirm key="existing" title="OpenClient was there before" yes="Use those files" onClose={() => setAsk(null)} onYes={() => go(ask.to, true)}>
          <p>There are already settings and covers in {where}. OpenClient can restart and use those instead of the ones you have now.</p>
          <p>Nothing is deleted. The files you use now stay in {path}, so you can go back.</p>
        </Confirm>
      ) : (
        <Confirm key="move" title="Move OpenClient's own files?" yes="Move and restart" onClose={() => setAsk(null)} onYes={() => go(ask.to, false)}>
          <p>They go to {where}. OpenClient copies everything, restarts, and only then deletes the old files. Your apps stay where they are.</p>
          {ask.to && <p>On a USB drive or SD card? Then OpenClient can only start while it's connected.</p>}
        </Confirm>
      ))}
    </>
  );
}

export function StorageTab({ data }: { data: State }) {
  return (
    <>
      <p className="mb-2 text-dim">Every app gets its own folder inside one of these locations. With more than one, OpenClient asks where a new app should go.</p>
      {data.libraries.map((l) => {
        const apps = data.boxes.filter((b) => b.installed && (b.library ?? "main") === l.id).length;
        return (
          <Row key={l.id} title={l.path} hint={`${apps} app${apps === 1 ? "" : "s"}${l.id === data.libraryDefault ? ", used for new apps" : ""}`}>
            <Btn onClick={() => attempt(api.openFolder(null, l.path))}>{openWord(data.os)}</Btn>
            {l.id !== data.libraryDefault && <Btn onClick={() => attempt(api.libraryDefault(l.id))}>Use for new apps</Btn>}
            {l.id !== "main" && <Btn onClick={() => attempt(api.libraryRemove(l.id))}>Remove</Btn>}
          </Row>
        );
      })}
      <Btn className="mt-4" kind="main" onClick={addLocation}>Add a location</Btn>
      <p className="mt-3 text-sm text-dim">To move an app, open it and go to Settings &gt; Stored in.</p>
      <OldRules data={data} />
      <Home data={data} />
    </>
  );
}

/** Says what will be downloaded from where, and asks which folder it should go to. */
export function InstallWhere({ box, onClose }: { box: Box; onClose: () => void }) {
  const data = useStore().data!;
  return (
    <Dialog title={data.libraries.length > 1 ? `Where should ${box.name} go?` : `Install ${box.name}?`} onClose={onClose}>
      <p className="mb-2 text-dim">OpenClient downloads {box.latest?.tag ? `version ${box.latest.tag}` : "it"} from {origin(box)}.{data.libraries.length > 1 ? "" : ` It goes in ${data.libraries[0].path}.`}</p>
      {data.libraries.length === 1 ? (
        <div className="flex justify-end gap-3">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn data-first kind="main" onClick={() => { onClose(); attempt(api.install(box.id)); }}>Install</Btn>
        </div>
      ) : (<div className="flex flex-col gap-1">
        {data.libraries.map((l) => (
          <button key={l.id} data-f data-first={l.id === data.libraryDefault || undefined} type="button" className="rounded px-3 py-2 text-left break-all focus:bg-raised"
            onClick={() => { onClose(); attempt(api.install(box.id, l.id)); }}>{l.path}</button>
        ))}
      </div>)}
    </Dialog>
  );
}
