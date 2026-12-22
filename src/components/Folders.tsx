// The Storage tab, and choosing where an app goes.
import { open } from "@tauri-apps/plugin-dialog";
import { api, type Box, type State } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { Btn, Dialog, Row } from "./ui";

/** Opens the system's folder picker. */
export async function pickFolder(title: string): Promise<string | null> {
  const p = await attempt(open({ directory: true, multiple: false, title }));
  return typeof p === "string" ? p : null;
}

export async function addLocation() {
  const p = await pickFolder("Where should OpenClient make an OpenClientApps folder?");
  if (p && (await attempt(api.libraryAdd(p).then(() => true)))) toast("Location added");
}

export function StorageTab({ data }: { data: State }) {
  return (
    <>
      <p className="mb-2 text-dim">Every app gets its own folder inside one of these locations. With more than one, OpenClient asks where a new app should go.</p>
      {data.libraries.map((l) => {
        const apps = data.boxes.filter((b) => b.installed && (b.library ?? "main") === l.id).length;
        return (
          <Row key={l.id} title={l.path} hint={`${apps} app${apps === 1 ? "" : "s"}${l.id === data.libraryDefault ? ", used for new apps" : ""}`}>
            {l.id !== data.libraryDefault && <Btn onClick={() => attempt(api.libraryDefault(l.id))}>Use for new apps</Btn>}
            {l.id !== "main" && <Btn onClick={() => attempt(api.libraryRemove(l.id))}>Remove</Btn>}
          </Row>
        );
      })}
      <Btn className="mt-4" kind="main" onClick={addLocation}>Add a location</Btn>
      <p className="mt-3 text-sm text-dim">To move an app, open it and go to Settings &gt; Stored in.</p>
    </>
  );
}

/** Asks where to install, but only when there is a choice. */
export function InstallWhere({ box, onClose }: { box: Box; onClose: () => void }) {
  const data = useStore().data!;
  return (
    <Dialog title={`Where should ${box.name} go?`} onClose={onClose}>
      <div className="flex flex-col gap-1">
        {data.libraries.map((l) => (
          <button key={l.id} data-f data-first={l.id === data.libraryDefault || undefined} type="button" className="rounded px-3 py-2 text-left break-all focus:bg-raised"
            onClick={() => { onClose(); attempt(api.install(box.id, l.id)); }}>{l.path}</button>
        ))}
      </div>
    </Dialog>
  );
}
