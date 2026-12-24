// The question before something disappears from your library. What it says depends on where it came from.
import { api, isOwn } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { Confirm } from "./ui";

export function RemoveRepo({ id, title, mode, onClose }: { id: string; title: string; mode: string; onClose: () => void }) {
  const data = useStore().data!, own = data.boxes.find((b) => b.id === id && isOwn(b));
  const copy = !!own?.installed && !own.program; // it came out of the backup, so it's in OpenClient's own folder
  const go = async () => { if ((await attempt(api.removeRepo(id).then(() => true)))) toast(`Removed ${title}`); };
  return (
    <Confirm title={`Remove ${title}?`} yes={mode === "bare" || copy ? "Remove and delete" : "Remove"} onClose={onClose} onYes={go}>
      {mode === "manifest" ? <p>Its modules and their tiles go away. Apps you installed from it stay, with their saves, as normal repositories.</p>
        : mode === "bare" ? <p>This deletes the app, its artwork and the saves it keeps in its own folder. {data.backup.folder ? "Your backup keeps a copy of those saves." : "It can't be undone."}</p>
        : copy ? <p>This deletes the copy of the program that came from your backup, and its artwork. The copy in your backup stays.</p>
        : <p>The tile and its artwork go away. The program and its saves stay on your computer.</p>}
      {own?.keeps_program != null && <p>The copy of the whole program is taken out of your backup.</p>}
    </Confirm>
  );
}
