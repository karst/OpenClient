// The question you get when you press B or Esc on the main page. The same button again takes you back.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { DRIVE } from "../api";
import type { Mode } from "../input/input";
import { attempt, useStore } from "../state/store";
import { Glyph } from "./PromptBar";
import { syncText } from "./Sync";
import { Btn, Dialog, size } from "./ui";

export function Exit({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const { data, syncing, progress } = useStore();
  const { boxes, backup } = data!;
  const copying = boxes.find((b) => b.copying.length), copy = copying && progress[copying.id];
  // Without internet, waiting won't finish a backup to Google Drive. A folder doesn't need internet.
  const can = backup.folder !== DRIVE || navigator.onLine;
  const saving = can && !!(syncing || copying);
  const step = syncing ? syncText(syncing) : copy ? `${copy.stage}, ${size(Math.max(0, copy.total - copy.done))} left` : "Copying your own games";
  const names = (list: typeof boxes) => list.map((b) => b.name).join(", ");
  const running = boxes.filter((b) => b.running), installing = boxes.filter((b) => b.busy);
  return (
    <Dialog title={saving ? "Your backup isn't finished yet" : "Close OpenClient?"} onClose={onClose} foot={<>
      <Btn onClick={onClose} aria-label="Cancel" className="flex items-center gap-2"><Glyph name="back" mode={mode} />{saving ? "Keep it open" : "Cancel"}</Btn>
      <Btn kind="main" data-first aria-label="Close OpenClient" className="flex items-center gap-2" onClick={() => attempt(getCurrentWindow().close())}><Glyph name="select" mode={mode} />{saving ? "Close anyway" : "Close"}</Btn>
    </>}>
      {saving && <div className="rounded border-l-4 border-warn bg-raised/60 px-4 py-3">
        <p className="font-semibold text-warn tabular-nums">{step}</p>
        <p className="mt-1">If you close OpenClient now, your newest saves may not reach your other computers. It goes on with the backup the next time you open it here.</p>
      </div>}
      {running.length > 0 && <p className="text-dim">{names(running)} is still running. OpenClient stops counting its play time when you close it.</p>}
      {installing.length > 0 && <p className="text-dim">Still installing: {names(installing)}. You'll have to start that again.</p>}
      {!can && <p className="text-dim">There's no internet now, so your backup goes on the next time you open OpenClient here.</p>}
      {!saving && can && !running.length && !installing.length && <p className="text-dim">Are you sure you want to stop?</p>}
    </Dialog>
  );
}
