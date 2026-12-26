// Small building blocks that the bigger components share.
import { describe, size, type Progress } from "../state/progress";
import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Layer } from "../input/input";

export function Btn({ kind = "", disabled, onClick, className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "" | "main" | "play" }) {
  // aria-disabled instead of disabled: a disabled button would lose focus, and your place with it.
  return <button data-f type="button" className={`btn ${kind} ${className}`} aria-disabled={disabled || undefined} onClick={disabled ? undefined : onClick} {...p} />;
}

/** `foot` holds the buttons. They stay in view while a long text above them scrolls. */
export function Dialog({ title, onClose, children, foot, wide }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-40 grid grid-rows-1 place-items-center bg-black/70 p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer on={(a) => a === "back" && onClose()} label={title} className={`flex max-h-full w-full flex-col rounded-lg bg-panel shadow-2xl ${wide ? "max-w-4xl" : "max-w-xl"}`}>
        <h2 className="px-6 pt-5 text-xl font-bold">{title}</h2>
        <div className="scroll flex min-h-0 flex-col gap-4 px-6 pt-3 pb-6">{children}</div>
        {foot && <div className="flex shrink-0 flex-wrap justify-end gap-3 border-t border-line px-6 py-4">{foot}</div>}
      </Layer>
    </div>
  );
}

export function Confirm({ title, yes, onYes, onClose, children }: { title: string; yes: string; onYes: () => void; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog title={title} onClose={onClose} foot={<>
      <Btn onClick={onClose} data-first>Cancel</Btn>
      <Btn kind="main" onClick={() => { onYes(); onClose(); }}>{yes}</Btn>
    </>}>
      <div className="flex flex-col gap-2 text-dim">{children}</div>
    </Dialog>
  );
}

export function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 border-b border-line py-3 last:border-0 md:grid-cols-2">
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        {hint && <div className="text-sm break-words text-dim">{hint}</div>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">{children}</div>
    </div>
  );
}

export function Toggle({ on, onChange, label, first }: { on: boolean; onChange: (on: boolean) => void; label: string; first?: boolean }) {
  return (
    <button data-f data-first={first || undefined} type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`h-7 w-13 rounded-full p-1 ${on ? "bg-accent" : "bg-line"}`}>
      <span className={`block size-5 rounded-full bg-white transition-transform ${on ? "translate-x-6" : ""}`} />
    </button>
  );
}

/** Text that saves itself when you leave the box or press Enter. */
export function TextField({ value, onSave, label, placeholder, multiline, secret }: { value: string; onSave: (v: string) => void; label: string; placeholder?: string; multiline?: boolean; secret?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => { if (draft !== null && draft !== value) onSave(draft); setDraft(null); };
  const shared = { "data-f": true, className: "field", "aria-label": label, placeholder, value: draft ?? value, spellCheck: false, onBlur: save };
  return multiline
    ? <textarea {...shared} rows={3} onChange={(e) => setDraft(e.target.value)} />
    : <input {...shared} type={secret ? "password" : "text"} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />;
}

/** A drop-down that also works with a controller. */
export function Choice({ title, value, options, onPick }: { title: string; value: string; options: { id: string; name: string }[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false), [find, setFind] = useState("");
  const long = options.length > 40, words = find.trim().toLowerCase();
  const shown = long ? options.filter((o) => o.name.toLowerCase().includes(words)).slice(0, words ? 200 : undefined) : options;
  return (
    <>
      <Btn onClick={() => { setFind(""); setOpen(true); }} className="max-w-full" aria-label={title}><span className="truncate">{options.find((o) => o.id === value)?.name ?? (value || "Choose")}</span> ▾</Btn>
      {open && (
        <Dialog title={title} onClose={() => setOpen(false)}>
          {options.length === 0 && <p className="text-dim">Nothing to choose from.</p>}
          {long && <input data-f className="field mb-2" type="text" aria-label="Search" placeholder="Search" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />}
          {long && shown.length === 0 && <p className="text-dim">Nothing found.</p>}
          <div className="flex flex-col gap-1">
            {shown.map((o) => (
              <button key={o.id} data-f data-first={o.id === value || undefined} type="button" onClick={() => { setOpen(false); onPick(o.id); }}
                className={`rounded px-3 py-2 text-left break-all focus:bg-raised ${o.id === value ? "font-bold text-accent" : ""}`}>{o.name}</button>
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

export const Pad = () => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M7.5 6.5h9a5 5 0 0 1 4.9 4l.9 4.7a2.5 2.5 0 0 1-4.4 2L16 15H8l-1.9 2.2a2.5 2.5 0 0 1-4.4-2l.9-4.7a5 5 0 0 1 4.9-4z" />
    <path d="M8 9.3v3M6.5 10.8h3M15 12h.01M17 9.8h.01" />
  </svg>
);

export const Gear = () => (
  <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
    <circle cx="12" cy="12" r="3.2" />
    <path strokeLinejoin="round" d="M10.3 3h3.4l.5 2.5 1.7 1 2.4-.9 1.7 3-1.9 1.6v2l1.9 1.6-1.7 3-2.4-.9-1.7 1-.5 2.5h-3.4l-.5-2.5-1.7-1-2.4.9-1.7-3 1.9-1.6v-2L4 8.600l1.700-3 2.400.9 1.700-1z" />
  </svg>
);

/** A progress bar with words: what's happening, how much is done and how long it still takes. */
export function Bar({ p, stage, more }: { p?: Progress; stage?: string; more?: string }) {
  const words = [stage ?? p?.stage, ...(p ? describe(p, Date.now()) : [])].filter(Boolean), pct = p?.total ? (p.done / p.total) * 100 : null;
  return (
    <div>
      <p className="text-sm tabular-nums">{words.join(" · ") || (stage === "" ? "" : "One moment...")}{more}</p>
      <p className="h-5 truncate text-xs text-dim">{p?.note}</p>
      <div role="progressbar" aria-label={p?.stage || "Working"} aria-valuenow={pct === null ? undefined : Math.round(pct)} aria-valuemin={0} aria-valuemax={100} className="relative h-1.5 overflow-hidden rounded bg-line/60">
        <div className={`h-full rounded bg-accent transition-[width] ${pct === null ? "waiting w-1/4" : ""}`} style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
    </div>
  );
}

export { size };

/** GitLab doesn't tell how large a download is. */
export const fileName = (a: { name: string; size: number }) => (a.size ? `${a.name} (${size(a.size)})` : a.name);
