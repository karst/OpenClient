// The Changelog tab in the settings: what changed in OpenClient, and in each module you have.
import { useMemo, useState } from "react";
import own from "../../CHANGELOG.md?raw"; // goes into the program when it's built, so it always fits your version
import type { State } from "../api";
import { dayTitle, readChangelog } from "../changelog";

function Days({ text }: { text: string }) {
  const days = useMemo(() => readChangelog(text), [text]);
  if (!days.length) return <p className="mt-2 text-dim">This module doesn't have a changelog yet.</p>;
  return days.map((d) => (
    <section key={d.title} className="mt-4">
      <h4 className="font-bold text-accent">{dayTitle(d.title)}</h4>
      <ul className="mt-1 list-disc space-y-1.5 pl-5 marker:text-dim">{d.changes.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul>
    </section>
  ));
}

/** One module: closed until you choose it, so the list of modules stays short. */
function ModuleChanges({ name, text }: { name: string; text: string }) {
  const [open, setOpen] = useState(false), newest = useMemo(() => readChangelog(text)[0]?.title, [text]);
  return (
    <section className="border-b border-line last:border-0">
      {/* data-read-part: up and down scroll the open text, see input.tsx */}
      <button data-f data-read-part={open || undefined} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-4 rounded px-3 py-4 text-left focus:bg-raised">
        <span className="min-w-0 flex-1 truncate text-lg font-bold">{name}</span>
        <span className="shrink-0 text-sm text-dim">{newest ? dayTitle(newest) : "No changelog"}</span>
        <svg viewBox="0 0 24 24" className={`size-5 shrink-0 text-dim transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && <div className="px-3 pb-6"><Days text={text} /></div>}
    </section>
  );
}

const TABS = { app: "OpenClient", modules: "Modules" };

export function ChangelogTab({ data }: { data: State }) {
  const [tab, setTab] = useState<keyof typeof TABS>("app");
  const modules = data.boxes.filter((b) => b.module).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <div role="tablist" aria-label="Changelog of" className="flex gap-1">
        {/* data-read: up and down scroll the text below, see input.tsx */}
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => <button key={t} data-f data-read={t !== tab || t === "app" || !modules.length || undefined} type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)} className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${t === tab ? "bg-ink text-bg" : "text-dim focus:text-ink"}`}>{TABS[t]}</button>)}
      </div>
      {tab === "app" ? <><p className="mt-4 text-sm text-dim">You have {data.app.version}</p><Days text={own} /></>
        : modules.length ? <div className="mt-4">{modules.map((b) => <ModuleChanges key={b.id} name={b.name} text={b.changelog} />)}</div>
        : <p className="mt-4 text-dim">You don't have any modules yet. You can add them on the Modules tab of the settings.</p>}
    </>
  );
}
