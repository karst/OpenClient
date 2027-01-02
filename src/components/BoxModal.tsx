import { useEffect, useRef, useState } from "react";
import { api, isOwn, origin, fileUrl, type Box } from "../api";
import { Layer, type Action } from "../input/input";
import { Blocks } from "../modules/Blocks";
import { tell } from "../modules/ModuleHost";
import { backFrom } from "../modules/ui";
import { attempt, set, toast, useStore } from "../state/store";
import { latestSave, playtime, when } from "../format";
import { play } from "../sound";
import { AppearanceTab } from "./Appearance";
import { FoldersTab, InstallWhere } from "./Folders";
import { locate } from "./OwnApp";
import { SettingsTab } from "./SettingsTab";
import { AddToSteam } from "./AddToSteam";
import { NewVersion } from "./NewVersion";
import { Bar, Btn, Confirm, Pad } from "./ui";

function Overview({ box }: { box: Box }) {
  const { logs } = useStore();
  const [open, setOpen] = useState(false), log = logs[box.id] ?? [], end = useRef<HTMLPreElement>(null);
  useEffect(() => { end.current?.scrollTo(0, end.current.scrollHeight); }, [log.length, open]);
  return (
    <>
      {box.description && <p className="mb-2 max-w-prose">{box.description}</p>}
      {box.source && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
          <dt className="text-dim">Source</dt><dd>{origin(box)}</dd>
          <dt className="text-dim">Installed</dt><dd>{box.installed?.version ?? "No"}</dd>
          <dt className="text-dim">Newest</dt><dd>{box.latest?.tag ?? "No releases found"}{box.prerelease && <span className="text-dim"> (develop versions are on)</span>}{box.skipped && box.skipped === box.latest?.tag && <span className="text-dim"> ({box.feed?.paste ? "skipped" : "skipped, because you went back from it"})</span>}</dd>
          {box.installed && <><dt className="text-dim">SHA-256</dt><dd className="text-sm break-all">{box.installed.sha256} <span className="text-dim">{box.installed.verified ? "(matches the published hash)" : "(the project publishes no hash to compare with)"}</span></dd></>}
        </dl>
      )}
      {isOwn(box) && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
          <dt className="text-dim">Source</dt><dd>Added by you</dd>
          <dt className="text-dim">Program</dt><dd className="break-all">{box.program ?? (box.installed ? `A copy from your backup, in ${box.folder}` : "Not on this computer yet")}</dd>
        </dl>
      )}
      <Btn className="mt-4" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide log" : "Show log"}</Btn>
      {open && <pre ref={end} data-f tabIndex={0} aria-label="Log" className="scroll mt-3 max-h-56 rounded bg-[#0a0e14] p-3 text-xs whitespace-pre-wrap">{log.join("\n") || "Nothing yet."}</pre>}
    </>
  );
}

export function BoxModal({ box, start, onClose }: { box: Box; start: string; onClose: () => void }) {
  const { progress, moduleUi, data, show } = useStore();
  const [tab, setTab] = useState(start), [trust, setTrust] = useState(false), [where, setWhere] = useState(false), [starting, setStarting] = useState(false);
  const tile = box.shortcut?.key, owner = box.shortcut?.parent ?? box.id; // whose module draws the extra tabs
  const extra = (tile ? moduleUi[owner]?.tiles[tile] : moduleUi[owner]?.tabs) ?? [];
  const parent = box.shortcut && data!.boxes.find((b) => b.id === box.shortcut!.parent); // a tile that starts something inside another app
  const own = extra.map((t) => [`m:${t.id}`, t.title]);
  // A tile is all about what's inside, so there the module comes first.
  const inside = !tile && moduleUi[owner]?.title; // the module has something open, like one instance
  const tabs = inside && own.length ? own : tile && own.length ? [...own, ["appearance", "Appearance"], ["settings", "Tile"], ["folders", "Folders"]] : [["overview", "Overview"], ["appearance", "Appearance"], ["settings", "Settings"], ["folders", "Folders"], ...own];
  const here = tabs.some((t) => t[0] === tab) ? tab : tabs[0][0]; // a module tab can disappear
  useEffect(() => { if (tile) tell(owner, "open", { tile }); }, [owner, tile, !!moduleUi[owner]]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (show && show.box === owner && show.tile === (tile ?? "")) { setTab(`m:${show.tab}`); set({ show: null }); } }, [show, owner, tile]);
  const seen = useRef(here);
  useEffect(() => {
    if (seen.current !== here) document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    seen.current = here;
  }, [here]);
  const p = progress[box.id], pct = p?.total ? Math.round((p.done / p.total) * 100) : 0;
  const launch = async (sure: boolean) => {
    // Some modules start the app themselves, because they first get things ready.
    const own = box.module?.enabled && moduleUi[box.id] ? box.module.def.launch : "";
    if (own) return tell(box.id, "action", { id: own });
    setStarting(true); // it may first get your newest saves from the backup
    const ok = await attempt(api.launch(box.id, sure));
    setStarting(false);
    if (ok === false) setTrust(true); else if (ok) play("launch");
  };
  const look = async () => {
    setStarting(true);
    const problems = await attempt(api.check(box.repo_id));
    setStarting(false);
    if (problems?.length) toast(problems.join(" "), true);
  };
  const [asking, setAsking] = useState(false), [kill, setKill] = useState(false), [killing, setKilling] = useState(false), [steam, setSteam] = useState(false), [fresh, setFresh] = useState(false);
  const buttons = async () => {
    if ((await attempt(api.steamHas(box.id))) === "no") return setSteam(true);
    setAsking(true); // the first time, Steam adds it to the library
    if (await attempt(api.openLayout(box.id).then(() => true))) toast(`Opening ${box.name} in Steam. Nothing to see? In Steam's library, open ${box.name} and press the controller icon.`);
    setAsking(false);
  };
  const mine = isOwn(box), copy = mine && box.copy_here, plays = !!box.source || !!box.shortcut || mine;
  const install = () => (data!.libraries.length > 1 ? setWhere(true) : attempt(api.install(box.id)));
  const primary: { label: string; kind: "main" | "play" | ""; run?: () => void } =
    box.busy ? { label: p?.stage ? `${p.stage}${p.stage === "Downloading" ? ` ${pct}%` : "..."}` : "Working...", kind: "" }
    : box.starting ? { label: "Starting...", kind: "" }
    : box.running && p?.stage ? { label: "Working...", kind: "" }
    : box.running ? (data!.canResume ? { label: "Resume", kind: "play", run: () => attempt(api.resume(box.id)) } : { label: "Running", kind: "" })
    : box.waiting ? { label: p?.stage === "Downloading" ? "Downloading..." : "Waiting for your browser...", kind: "" }
    : starting ? { label: box.installed || box.shortcut ? "Starting..." : "Checking...", kind: "" }
    : box.shortcut ? (parent?.installed ? { label: "Launch", kind: "play", run: () => launch(false) } : parent?.busy ? { label: `Installing ${parent.name}...`, kind: "" } : { label: `Install ${parent?.name ?? "its app"}`, kind: "main", run: () => { if (parent) set({ install: parent.id }); } })
    : mine && !box.installed ? (copy ? { label: "Get it from your backup", kind: "main", run: () => attempt(api.programGet(box.id)) } : { label: "Choose the program", kind: "main", run: () => void locate(box, data!.os) })
    // Not knowing any version is something else than having none for this computer. Usually the check failed.
    : !box.installed && !box.latest ? { label: "Look for a download", kind: "main", run: look }
    : !box.installed ? { label: box.file ? "Install" : "No download for this system", kind: box.file ? "main" : "", run: box.file ? install : undefined }
    : box.has_update ? { label: `Update to ${box.latest!.tag}`, kind: "main", run: () => attempt(api.install(box.id)) }
    : { label: "Launch", kind: "play", run: () => launch(false) };
  const on = (a: Action) => {
    const step = a === "filter" ? 1 : a === "filterBack" ? -1 : 0;
    if (step) setTab(tabs[(tabs.findIndex((t) => t[0] === here) + step + tabs.length) % tabs.length][0]);
    else if (a === "art") setTab("appearance");
    else if (a === "back") {
      // One step back inside the module, like from a list of mods to browse to the mods you have.
      const back = backFrom(extra, here, !!inside);
      if (!back) return onClose();
      setTab(back.tab);
      // A fixed place to go on from. Otherwise it's whatever is closest, which can be a Delete button.
      document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      tell(owner, "action", { id: back.id, tile });
    }
  };
  return (
    <div className="fixed inset-0 z-10 bg-black/60 p-[4vh_5vw]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer on={on} label={box.name} className="mx-auto flex h-full max-w-6xl flex-col overflow-hidden rounded-lg bg-panel shadow-2xl">
        <div className="relative flex shrink-0 flex-col justify-end gap-4 px-8 pt-14 pb-5" style={{ background: box.appearance.tint ?? "#1d2733" }}>
          {box.artwork.hero && <img src={fileUrl(box.artwork.hero)} alt="" className="absolute inset-0 size-full object-cover" />}
          <div className="absolute inset-0 bg-linear-to-t from-panel to-panel/20" />
          <div className="relative">{inside ? <h2 className="text-4xl font-extrabold">{inside}<span className="ml-3 text-lg font-semibold text-dim">in {box.name}</span></h2> : box.artwork.logo ? <img src={fileUrl(box.artwork.logo)} alt={box.name} className="h-20 max-w-md object-contain object-left drop-shadow-lg" /> : <h2 className="text-4xl font-extrabold">{box.name}</h2>}</div>
          <div className="relative flex flex-wrap gap-3">
            {plays && (!inside || box.running || box.starting) && <Btn data-first kind={primary.kind} disabled={!primary.run} onClick={primary.run} className="min-w-44 !py-3 text-lg">{primary.label}</Btn>}
            {box.running && <Btn disabled={killing} onClick={() => setKill(true)} className="!py-3 text-bad">{killing ? "Closing..." : "Force close"}</Btn>}
            {box.has_update && !box.busy && !box.running && !box.starting && !inside && <Btn onClick={() => launch(false)}>Launch {box.installed!.version}</Btn>}
            {box.waiting && !box.busy && <Btn onClick={() => attempt(api.stopWaiting(box.id))}>{p?.stage ? "Stop the download" : "Stop waiting"}</Btn>}
            {!!box.feed?.paste && !box.busy && !inside && <Btn onClick={() => setFresh(true)}>New version</Btn>}
            {data!.controller && data!.steam.found && (box.installed || parent?.installed) && !inside && <Btn disabled={asking} onClick={buttons} title="Choose its buttons in Steam" className="flex items-center gap-2"><Pad />{asking ? "Asking Steam..." : "Controller"}</Btn>}
            {!inside && <Btn onClick={() => attempt(api.edit(box.id, { favorite: !box.favorite }))}>{box.favorite ? "★ Favorite" : "☆ Add to favorites"}</Btn>}
            {copy && !box.installed && !box.busy && <Btn onClick={() => locate(box, data!.os)}>It's already on this computer</Btn>}
            {plays && !inside && (
              <dl className="ml-auto flex items-center gap-6 text-sm">
                <div><dt className="text-xs font-bold tracking-wide text-dim uppercase">Play time</dt><dd className="font-semibold">{playtime(box.played)}</dd></div>
                <div><dt className="text-xs font-bold tracking-wide text-dim uppercase">Last played</dt><dd className="font-semibold">{when(box.last_played)}</dd></div>
                {box.latest_save && data!.backup.folder && !box.no_backup && <div><dt className="text-xs font-bold tracking-wide text-dim uppercase">Latest save</dt><dd className="font-semibold">{latestSave(box.latest_save)}</dd></div>}
              </dl>
            )}
            <Btn className={plays && !inside ? "" : "ml-auto"} onClick={onClose}>Close</Btn>
          </div>
          {box.waiting && !p?.stage && <p className="relative max-w-prose">Press <b>Download</b> on the MediaFire page that just opened. With OpenClient's own Firefox, the browser closes then, and you see here how far it is. Another browser has to stay open until the download is ready. Keep OpenClient open too: it installs version {box.latest?.tag} by itself.</p>}
          {p?.stage
            ? <div className="relative"><Bar p={p} more={box.copying.length > 1 ? `, and ${box.copying.length - 1} more after this` : ""} /></div>
            : <div className="relative h-1 rounded bg-line/60" />}
        </div>
        <div className="flex shrink-0 flex-wrap gap-x-1 border-b border-line px-6" role="tablist">
          {tabs.map(([id, title]) => (
            <button key={id} data-f type="button" role="tab" aria-selected={id === here} onClick={() => setTab(id)}
              className={`my-1.5 rounded px-3 py-1.5 font-semibold ${id === here ? "text-accent" : "text-dim focus:text-ink"}`}>{title}</button>
          ))}
        </div>
        <div className="scroll flex-1 px-8 py-5">
          {here === "overview" && <Overview box={box} />}
          {here === "appearance" && <AppearanceTab box={box} />}
          {steam && <AddToSteam box={box} onClose={() => setSteam(false)} onAdded={buttons} />}
          {here === "settings" && <SettingsTab box={box} />}
          {here === "folders" && <FoldersTab box={box} />}
          {extra.filter((t) => `m:${t.id}` === here).map((t) => <Blocks key={t.id} box={owner} tile={tile} blocks={t.blocks} />)}
        </div>
      </Layer>
      {fresh && <NewVersion box={box} onClose={() => setFresh(false)} />}
      {where && <InstallWhere box={box} onClose={() => setWhere(false)} />}
      {kill && box.running && (
        <Confirm title={`Force ${box.name} to close?`} yes="Force close" onClose={() => setKill(false)} onYes={async () => { setKilling(true); await attempt(api.forceClose(box.id)); setKilling(false); }}>
          <p>It stops right away, without saving. Anything you didn't save in the game is lost.</p>
          <p>Can you still use the game? Then it's better to close it from its own menu.</p>
        </Confirm>
      )}
      {trust && (
        <Confirm title={`Run ${parent?.name ?? box.name}?`} yes="Run it" onClose={() => setTrust(false)} onYes={() => launch(true)}>
          <p>{mine ? "This program came out of your own backup." : `This program was downloaded from ${origin(parent ?? box)}.`} It can do anything on this computer that you can. Only run it if you trust {mine ? "it" : "that project"}.</p>
          <p>OpenClient asks this once per app.</p>
        </Confirm>
      )}
    </div>
  );
}
