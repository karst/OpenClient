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

const TABS = { app: "OpenClient", modules: "Modules" };

export function ChangelogTab({ data }: { data: State }) {
  const [tab, setTab] = useState<keyof typeof TABS>("app");
  const modules = data.boxes.filter((b) => b.module).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <div role="tablist" aria-label="Changelog of" className="flex gap-1">
        {/* data-read: up and down scroll the text below, see input.tsx */}
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => <button key={t} data-f data-read type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)} className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${t === tab ? "bg-ink text-bg" : "text-dim focus:text-ink"}`}>{TABS[t]}</button>)}
      </div>
      {tab === "app" ? <><p className="mt-4 text-sm text-dim">You have {data.app.version}</p><Days text={own} /></>
        : modules.length ? modules.map((b) => <section key={b.id} className="mt-6 border-b border-line pb-6 last:border-0"><h3 className="text-lg font-bold">{b.name}</h3><Days text={b.changelog} /></section>)
        : <p className="mt-4 text-dim">You don't have any modules yet. You can add them on the Modules tab of the settings.</p>}
    </>
  );
}
