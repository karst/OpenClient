// The question before something disappears from your library. What it says depends on where it came from.
import { api, isOwn } from "../api";
import { attempt, toast, useStore } from "../state/store";
import { pickFolder } from "./Folders";
import { Btn, Confirm, Dialog } from "./ui";

export function RemoveRepo({ id, title, mode, onClose }: { id: string; title: string; mode: string; onClose: () => void }) {
  const data = useStore().data!, own = data.boxes.find((b) => b.id === id && isOwn(b));
  // The original, and maybe the only one. A copy that came out of the backup is something else.
  const only = !!own?.inside && (own.moved_in || !!own.program);
  const copy = !!own?.installed && !own.program;
  const savesToo = own?.saves_inside && <p className="text-dim">Its saves are in OpenClient's folder, so those are deleted. {data.backup.folder && !own.no_backup ? "Your backup keeps a copy." : "They aren't in a backup, so you can't get them back."}</p>;
  const go = async (deleteGame = false) => { if ((await attempt(api.removeRepo(id, deleteGame).then(() => true)))) toast(`Removed ${title}`); };
  const moveOut = async () => {
    const p = await pickFolder(`Where should the folder of ${title} go?`), at = p && (await attempt(api.ownMoveOut(id, p)));
    if (!at) return;
    onClose();
    await go();
    toast(`Removed ${title} from OpenClient. The game is in ${at}`);
  };
  if (only) return (
    <Dialog title={`What should happen to ${title}?`} onClose={onClose} foot={<>
      <Btn data-first onClick={onClose}>Cancel</Btn>
      <Btn className="text-bad" onClick={() => { onClose(); void go(true); }}>Delete the game</Btn>
      {!own!.program && <Btn kind="main" onClick={moveOut}>Keep the game</Btn>}
    </>}>
      <p className="text-dim">The game itself is in OpenClient's folder, so this may be your only copy.</p>
      {!own!.program && <p className="text-dim"><b>Keep the game</b>: you choose a folder, and the game goes there. Only the tile goes away.</p>}
      {savesToo}
      <p className="text-dim"><b>Delete the game</b>: the game{own!.keeps_program != null ? ", also the copy in your backup," : ""} and its tile are gone. That can't be undone.</p>
      {!own!.program && own!.copy_here && <p className="text-dim">Do you only need the space? Then choose <b>Delete from this computer</b> in its settings. The copy in your backup stays.</p>}
    </Dialog>
  );
  return (
    <Confirm title={`Remove ${title}?`} yes={mode === "bare" || copy ? "Remove and delete" : "Remove"} onClose={onClose} onYes={() => go()}>
      {mode === "manifest" ? <p>Its modules and their tiles go away. Apps you installed from it stay, with their saves, as normal repositories.</p>
        : mode === "bare" ? <p>This deletes the app, its artwork and the saves it keeps in its own folder. {data.backup.folder ? "Your backup keeps a copy of those saves." : "It can't be undone."}</p>
        : copy ? <p>This deletes the copy of the program that came from your backup, and its artwork. The copy in your backup stays.</p>
        : <p>The tile and its artwork go away. The program {own?.saves_inside ? "stays" : "and its saves stay"} on your computer.</p>}
      {savesToo}
      {own?.keeps_program != null && <p>The copy of the whole program is taken out of your backup.</p>}
    </Confirm>
  );
}
