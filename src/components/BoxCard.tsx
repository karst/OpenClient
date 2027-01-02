import { useEffect, useState } from "react";
import { fileUrl, type Box } from "../api";
import { useStore } from "../state/store";

/** A cover we draw ourselves when there's no artwork. The colour follows from the name, so it stays the same. */
export function Fallback({ box }: { box: Box }) {
  const hue = [...box.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const words = box.name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_-]+/).filter(Boolean);
  const lines = words.slice(0, 4);
  const longest = Math.max(...lines.map((w) => w.length), 1);
  const fs = Math.min(92, 860 / longest);
  return (
    <svg viewBox="0 0 600 900" className="absolute inset-0 size-full" aria-hidden>
      <rect width="600" height="900" fill={box.appearance.tint ?? `hsl(${hue} 38% 24%)`} />
      <path d="M0 900V560L600 250V900Z" fill="#000" opacity=".22" />
      {lines.map((w, i) => <text key={i} x="50" y={130 + i * fs * 1.08} fontSize={fs} fontWeight="800" fill="#fff">{w}</text>)}
    </svg>
  );
}

export function status(b: Box): { text: string; tone: string } | null {
  if (b.busy) return { text: "Working", tone: "bg-accent text-[#041425]" };
  if (b.starting) return { text: "Starting", tone: "bg-accent text-[#041425]" };
  if (b.running) return { text: "Running", tone: "bg-play text-white" };
  if (b.has_update) return { text: "Update available", tone: "bg-warn text-[#241a02]" };
  if (b.installed) return { text: "Installed", tone: "bg-black/75 text-ink" };
  return null;
}

/** The cover of a game, or the one that we draw. */
export function Cover({ box }: { box: Box }) {
  const art = box.artwork.grid;
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [art]);
  return art && !broken ? <img src={fileUrl(art)} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} /> : <Fallback box={box} />;
}

export function BoxCard({ box, onOpen, onFocus, first }: { box: Box; onOpen: () => void; onFocus: () => void; first: boolean }) {
  const { progress, moduleUi } = useStore();
  const art = box.artwork.grid;
  const p = progress[box.id], badge = moduleUi[box.id]?.badge;
  const s = box.waiting && !box.busy ? { text: p?.total ? `Downloading ${Math.floor((p.done / p.total) * 100)}%` : "Waiting for your browser", tone: "bg-accent text-[#041425]" } : status(box);
  const { tint, radius, show_badges, show_title } = box.appearance;
  return (
    <button data-f data-box={box.id} data-first={first || undefined} type="button" onClick={onOpen} onFocus={onFocus} aria-label={`${box.name}${s ? `, ${s.text}` : ""}`}
      className="card" style={{ borderRadius: radius }}>
      <Cover box={box} />
      {tint && art && <span className="absolute inset-0 opacity-30" style={{ background: tint }} />}
      {(show_badges || box.busy || box.waiting) && (
        <span className="absolute inset-x-2 bottom-2 flex flex-wrap gap-1 text-xs font-bold">
          {s && <span className={`rounded-sm px-1.5 py-0.5 ${s.tone}`}>{s.text}</span>}
          {badge && <span className="rounded-sm bg-black/75 px-1.5 py-0.5">{badge}</span>}
        </span>
      )}
      {box.shortcut && show_title && art && <span className="absolute inset-x-0 top-0 bg-linear-to-b from-black/85 to-transparent px-3 pt-2.5 pb-8 text-left leading-tight font-bold">{box.name}</span>}
      {box.favorite && show_badges && <span className="absolute top-1.5 right-2 text-lg text-warn drop-shadow" aria-hidden>★</span>}
      {(box.busy || box.running || box.waiting) && p && p.total > 0 && <span className="absolute bottom-0 left-0 h-1 bg-accent" style={{ width: `${(p.done / p.total) * 100}%` }} />}
    </button>
  );
}
