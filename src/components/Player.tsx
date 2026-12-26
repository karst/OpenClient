// The small music player at the bottom right. It stays while you go through OpenClient, also on top of open windows.
import { useEffect, type ReactNode } from "react";
import { api } from "../api";
import { connectMusic, useMusic } from "../state/music";
import { attempt } from "../state/store";

const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const press = (what: string, to = 0) => void attempt(api.music(what, to));

function Key({ label, main, onClick, children }: { label: string; main?: boolean; onClick: () => void; children: ReactNode }) {
  return <button data-f type="button" aria-label={label} title={label} onClick={onClick} className={`grid size-11 shrink-0 place-items-center rounded-full ${main ? "bg-ink text-bg" : "text-dim hover:text-ink focus:text-ink"}`}><svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>{children}</svg></button>;
}

export function Player() {
  useEffect(connectMusic, []);
  const m = useMusic();
  if (!m) return null;
  const part = m.length ? Math.min(1, m.at / m.length) : 0;
  return (
    // data-everywhere: keyboard and controller can also get here from an open window, see input.tsx.
    <section data-everywhere aria-label="Music player" className="fixed right-4 bottom-14 z-[60] w-[22rem] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-raised p-3 shadow-2xl">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 pt-1 pl-1">
          <div className="truncate font-semibold">{m.title}</div>
          <div className="truncate text-sm text-dim">{[m.by, m.album !== m.title && m.album, m.of > 1 && `${m.n + 1} of ${m.of}`].filter(Boolean).join(" · ")}</div>
        </div>
        <Key label="Stop the music and close" onClick={() => press("stop")}><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></Key>
      </div>
      <div className="flex items-center gap-1">
        {m.of > 1 && <Key label="Previous song" onClick={() => press("back")}><path d="M6 5h2.5v14H6zM19 5v14L9.5 12z" /></Key>}
        <Key main label={m.paused ? "Go on" : "Pause"} onClick={() => press("toggle")}>{m.paused ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />}</Key>
        {m.of > 1 && <Key label="Next song" onClick={() => press("next")}><path d="M15.5 5H18v14h-2.5zM5 5v14l9.5-7z" /></Key>}
        <div className="min-w-0 flex-1 pl-2">
          {/* The bar is thin, but you can touch a bit above and below it too. */}
          <div className="cursor-pointer touch-none py-2.5" onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); press("seek", (e.clientX - r.left) / r.width); }}>
            <div role="progressbar" aria-label="How far the song is" aria-valuenow={Math.round(part * 100)} className="h-1.5 overflow-hidden rounded bg-line"><div className="h-full rounded bg-accent" style={{ width: `${part * 100}%` }} /></div>
          </div>
          <div className="-mt-1.5 flex justify-between text-xs text-dim tabular-nums"><span>{time(m.at)}</span>{m.length > 0 && <span>{time(m.length)}</span>}</div>
        </div>
      </div>
    </section>
  );
}
