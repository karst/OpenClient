// The sync icon next to the gear: turns while something goes to or from your backup, and says how much is left.
import type { SyncStep } from "../api";
import { useStore } from "../state/store";
import { size } from "./ui";

const left = (s: { files: number; done: number; total: number }) => `${s.files} file${s.files === 1 ? "" : "s"}, ${size(Math.max(0, s.total - s.done))} left`;

export function syncText(s: SyncStep) {
  if (!s) return "";
  if (s.step === "look") return "Looking for changes";
  if (s.step === "check") return `Checking ${s.name}`;
  return `${s.step === "up" ? "Uploading" : "Downloading"} ${left(s)}`;
}

export function SyncButton({ onClick }: { onClick: () => void }) {
  const { data, syncing, progress } = useStore();
  if (!data?.backup.folder) return null;
  // Your own games are copied separately, one at a time, because they're so large.
  const box = data.boxes.find((b) => b.copying.length && progress[b.id]?.stage), copy = box && progress[box.id];
  const last = data.backup.last, bad = !syncing && !copy && !!last?.error;
  const text = syncing && syncing.step !== "look" && syncing.step !== "check" ? syncText(syncing)
    : copy ? `${copy.stage}, ${size(Math.max(0, copy.total - copy.done))} left${box.copying.length > 1 ? `, and ${box.copying.length - 1} more` : ""}`
    : bad ? "Sync problem" : syncText(syncing);
  const idle = last ? `Synced ${new Date(last.time * 1000).toLocaleString()}` : "Not synced yet";
  return (
    <button data-f type="button" onClick={onClick} aria-label={`Backup. ${text || idle}`} title={bad ? last.error : text || idle}
      className={`flex min-w-0 items-center gap-2 rounded-full p-2 focus:bg-raised ${bad ? "text-warn" : ""}`}>
      {text && <span className="max-w-80 truncate pl-2 text-sm tabular-nums">{text}</span>}
      <svg viewBox="0 0 24 24" className={`size-6 shrink-0 ${syncing || copy ? "turning" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M20 11a8 8 0 0 0-14.300-4L3.500 9.500M3.500 4.500v5h5M4 13a8 8 0 0 0 14.300 4l2.200-2.500M20.500 19.500v-5h-5" />
      </svg>
    </button>
  );
}
