import { useStore } from "../state/store";
import { tell } from "../modules/ModuleHost";
import type { GearTab } from "./RepoDrawer";
import { Battery } from "./Battery";
import { SyncButton } from "./Sync";
import { Btn, Gear } from "./ui";

export const FILTERS = ["ALL", "INSTALLED", "UPDATES", "FAVORITES", "MODULES"] as const;
export type Filter = (typeof FILTERS)[number];

export function TopBar({ query, setQuery, filter, setFilter, openGear }: { query: string; setQuery: (q: string) => void; filter: Filter; setFilter: (f: Filter) => void; openGear: (tab: GearTab) => void }) {
  const { data, moduleUi } = useStore();
  const boxes = data?.boxes ?? [];
  const updates = boxes.filter((b) => b.has_update).length, working = boxes.filter((b) => b.busy).length;
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-3 px-8 pt-5 pb-3">
      <input id="search" data-f className="field max-w-72" placeholder="Search installed apps or repos..." aria-label="Search" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
      <nav className="flex gap-1" aria-label="Filter">
        {FILTERS.map((f) => (
          <button key={f} data-f type="button" aria-pressed={f === filter} onClick={() => setFilter(f)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-bold tracking-wide ${f === filter ? "bg-ink text-bg" : "text-dim focus:text-ink"}`}>
            {f}{f === "UPDATES" && updates > 0 && ` ${updates}`}
          </button>
        ))}
      </nav>
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {boxes.flatMap((b) => (moduleUi[b.id]?.actions ?? []).map((a) => <Btn key={b.id + a.id} onClick={() => tell(b.id, "action", { id: a.id })}>{a.label}</Btn>))}
        {boxes.some((b) => b.module?.changed) && <Btn onClick={() => openGear("modules")}>Review modules</Btn>}
        {data?.app.update && <Btn kind="main" onClick={() => openGear("app")}>Update OpenClient</Btn>}
        {(working > 0 || updates > 0) && <Btn onClick={() => openGear("repos")}>{working > 0 ? `Busy with ${working} app${working > 1 ? "s" : ""}` : `${updates} update${updates > 1 ? "s" : ""}`}</Btn>}
        <SyncButton onClick={() => openGear("backup")} />
        <button data-f type="button" onClick={() => openGear("repos")} aria-label="Repositories and settings" className="rounded-full p-2 focus:bg-raised"><Gear /></button>
        <Battery />
      </div>
    </header>
  );
}
