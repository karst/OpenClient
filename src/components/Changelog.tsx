// The Changelog tab in the settings: what changed in OpenClient, in each module you have, and in the apps you installed.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import own from "../../CHANGELOG.md?raw"; // goes into the program when it's built, so it always fits your version
import { api, type Box, type Note, type State } from "../api";
import { dayTitle, readChangelog } from "../changelog";
import { readNotes } from "../notes";
import { attempt } from "../state/store";
import { Btn } from "./ui";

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

/** One module or app: closed until you choose it, so the list stays short. */
function Part({ name, hint, children }: { name: string; hint: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="border-b border-line last:border-0">
      {/* data-read-part: up and down scroll the open text, see input.tsx */}
      <button data-f data-read-part={open || undefined} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-4 rounded px-3 py-4 text-left focus:bg-raised">
        <span className="min-w-0 flex-1 truncate text-lg font-bold">{name}</span>
        <span className="max-w-1/2 shrink-0 truncate text-sm text-dim">{hint}</span>
        <svg viewBox="0 0 24 24" className={`size-5 shrink-0 text-dim transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && <div className="px-3 pb-6">{children}</div>}
    </section>
  );
}

function ModuleChanges({ name, text }: { name: string; text: string }) {
  const newest = useMemo(() => readChangelog(text)[0]?.title, [text]);
  return <Part name={name} hint={newest ? dayTitle(newest) : "No changelog"}><Days text={text} /></Part>;
}

/** Asks the project's site as soon as you open the app, and not before. */
function Releases({ box }: { box: Box }) {
  const [notes, setNotes] = useState<Note[] | null>(null), [problem, setProblem] = useState("");
  useEffect(() => {
    let here = true;
    api.releaseNotes(box.id).then((n) => here && setNotes(n), (e) => here && setProblem(String(e)));
    return () => { here = false; };
  }, [box.id, box.installed?.version, box.prerelease]);
  return (
    <>
      {problem ? <p className="mt-2 text-warn">{problem}</p> : !notes ? <p className="mt-2 text-dim">Loading...</p>
        : !notes.length ? <p className="mt-2 text-dim">{box.name} doesn't publish a changelog that OpenClient can read. There may be news on its own page.</p>
        : notes.map((n) => <Release key={n.tag} note={n} />)}
      {(problem || notes) && <Btn className="mt-5" onClick={() => attempt(api.openProject(box.id))}>Open the project's page</Btn>}
    </>
  );
}

function Release({ note }: { note: Note }) {
  const lines = useMemo(() => readNotes(note.text), [note.text]);
  return (
    <section className="mt-4">
      <h4 className="font-bold break-words text-accent">{note.tag}{note.date && <span className="ml-2 text-sm font-normal text-dim">{dayTitle(note.date.slice(0, 10))}</span>}{note.prerelease && <span className="ml-2 text-sm font-normal text-dim">Test version</span>}{note.yours && <span className="ml-2 rounded-full bg-raised px-2 py-0.5 text-xs text-ink">You have this one</span>}</h4>
      <div className="mt-1 space-y-1.5 break-words">
        {lines.map((l, i) => l.kind === "title" ? <h5 key={i} className="pt-1 font-semibold">{l.text}</h5>
          : l.kind === "item" ? <p key={i} className="flex gap-2.5" style={{ paddingLeft: `${l.depth * 1.25}rem` }}><span aria-hidden className="text-dim">•</span><span className="min-w-0">{l.text}</span></p>
          : <p key={i}>{l.text}</p>)}
      </div>
    </section>
  );
}

const TABS = { app: "OpenClient", modules: "Modules", apps: "Apps" };

export function ChangelogTab({ data }: { data: State }) {
  const [tab, setTab] = useState<keyof typeof TABS>("app");
  const modules = data.boxes.filter((b) => b.module).sort((a, b) => a.name.localeCompare(b.name));
  const installed = data.boxes.filter((b) => b.installed && !b.shortcut).sort((a, b) => a.name.localeCompare(b.name));
  // A program that you added yourself has no project that we know of.
  const apps = installed.filter((b) => b.source), without = installed.filter((b) => !b.source);
  const rows = { app: 0, modules: modules.length, apps: apps.length };
  return (
    <>
      <div role="tablist" aria-label="Changelog of" className="flex gap-1">
        {/* data-read: up and down scroll the text below, see input.tsx */}
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => <button key={t} data-f data-read={t !== tab || !rows[t] || undefined} type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)} className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${t === tab ? "bg-ink text-bg" : "text-dim focus:text-ink"}`}>{TABS[t]}</button>)}
      </div>
      {tab === "app" ? <><p className="mt-4 text-sm text-dim">You have {data.app.version}</p><Days text={own} /></>
        : tab === "modules" ? (modules.length ? <div className="mt-4">{modules.map((b) => <ModuleChanges key={b.id} name={b.name} text={b.changelog} />)}</div>
          : <p className="mt-4 text-dim">You don't have any modules yet. You can add them on the Modules tab of the settings.</p>)
        : <>
          {apps.length ? <div className="mt-4">{apps.map((b) => <Part key={b.id} name={b.name} hint={b.has_update ? `${b.installed!.version}, update ready` : b.installed!.version}><Releases box={b} /></Part>)}</div>
            : <p className="mt-4 text-dim">{without.length ? "None of your installed apps come from a Git site." : "You haven't installed any apps yet."}</p>}
          {!!without.length && <p className="mt-4 px-3 text-sm text-dim">Added by yourself, so without a changelog: {without.map((b) => b.name).join(", ")}</p>}
        </>}
    </>
  );
}
