import { useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, fileUrl, standalone, type Box } from "./api";
import { Shelf, SortShelves } from "./components/Shelf";
import { BoxModal } from "./components/BoxModal";
import { Player } from "./components/Player";
import { PromptBar } from "./components/PromptBar";
import { SetupBackup } from "./components/Backup";
import { BrowseCloud } from "./components/Cloud";
import { Exit } from "./components/Exit";
import { RepoDrawer, type GearTab } from "./components/RepoDrawer";
import { FILTERS, TopBar, type Filter } from "./components/TopBar";
import { Btn, Confirm, Dialog, Gear, size } from "./components/ui";
import { Layer, useInput, type Action } from "./input/input";
import { LikeElsewhere } from "./components/Modules";
import { Links } from "./components/Links";
import { ModuleHost } from "./modules/ModuleHost";
import { OldApp } from "./components/OldApp";
import { InstallWhere } from "./components/Folders";
import { WhichOne } from "./components/WhichOne";
import { CollectionView } from "./components/Collection";
import { onShelves, tilesOf } from "./state/shelves";
import { attempt, connect, set, toast, useStore } from "./state/store";

const SORTS = ["Name", "Last played", "Recently added", "Most played"] as const;
const MATCH: Record<Filter, (b: Box) => boolean> = {
  ALL: () => true, INSTALLED: (b) => !!b.installed || !!b.shortcut, UPDATES: (b) => b.has_update, FAVORITES: (b) => b.favorite, MODULES: (b) => !!b.module?.enabled,
};

/** Already connected to a backup? Then show what's in it. Decided once, because restoring connects it halfway. */
function RestoreOrBrowse({ onClose }: { onClose: () => void }) {
  const [folder] = useState(useStore().data!.backup.folder);
  return folder ? <BrowseCloud folder={folder} onClose={onClose} /> : <SetupBackup onClose={onClose} />;
}

/** Opens once per app. It stays until you close it, also when there's nothing left to move. */
function Had({ box, onOpen }: { box: Box; onOpen: (id: string | null) => void }) {
  useEffect(() => { onOpen(box.id); }, []);
  return <OldApp box={box} onClose={() => onOpen(null)} />;
}

export function App() {
  const { data, toast: note, offer, question, install, failed, syncing } = useStore();
  const mode = useInput();
  const [query, setQuery] = useState(""), [filter, setFilter] = useState<Filter>("ALL"), [sort, setSort] = useState(0);
  const [gear, setGear] = useState<GearTab | null>(null), [restore, setRestore] = useState(false), [openBox, setOpenBox] = useState<{ id: string; tab: string } | null>(null), [focused, setFocused] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ id: string; edit: boolean } | null>(null); // a collection

  const [leaving, setLeaving] = useState(false);
  const installing = data?.boxes.find((b) => b.id === install && !b.installed);
  const [later, setLater] = useState<string[]>([]); // questions you closed without an answer, until the next start
  const [moving, setMoving] = useState<string | null>(null);
  useEffect(connect, []);
  useEffect(() => {
    const f11 = async (e: KeyboardEvent) => { if (e.key === "F11") { const w = getCurrentWindow(); w.setFullscreen(!(await w.isFullscreen())); } };
    addEventListener("keydown", f11);
    return () => removeEventListener("keydown", f11);
  }, []);

  const boxes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.boxes ?? [])
      .filter((b) => !standalone(b) && MATCH[filter](b) && (!q || `${b.name} ${b.source ?? ""}`.toLowerCase().includes(q)))
      .sort((a, b) => (sort === 1 ? (b.last_played ?? 0) - (a.last_played ?? 0) : sort === 2 ? b.added_at - a.added_at : sort === 3 ? b.played - a.played : 0) || a.name.localeCompare(b.name));
  }, [data, query, filter, sort]);

  // Looking for something? Then you want to see the game itself, and not the collection it's in.
  const loose = !!query.trim() || filter === "UPDATES" || filter === "FAVORITES";
  const tiles = useMemo(() => tilesOf(boxes, data?.boxes ?? [], loose ? [] : data?.collections ?? [], sort === 0), [boxes, data, loose, sort]);
  const shelves = useMemo(() => onShelves(tiles), [tiles]);
  const first = tiles.some((t) => t.id === focused) ? focused! : shelves[0]?.boxes[0].id;

  if (!data) return null;
  const current = data.boxes.find((b) => b.id === focused), group = tiles.find((t) => t.id === focused && t.collection);
  const hero = (current ? [current] : group?.boxes ?? []).find((b) => b.artwork.hero)?.artwork.hero;
  const open = (tab: string) => { if (group) setOpened({ id: group.id, edit: true }); else if (current) setOpenBox({ id: current.id, tab }); };
  const act = (a: Action) => {
    if (a === "menu") setGear("repos");
    else if (a === "filter" || a === "filterBack") setFilter((f) => FILTERS[(FILTERS.indexOf(f) + (a === "filter" ? 1 : -1) + FILTERS.length) % FILTERS.length]);
    else if (a === "sort") setSort((s) => (s + 1) % SORTS.length);
    else if (a === "art") open("appearance");
    else if (a === "options") open("settings");
    else if (a === "search") document.getElementById("search")?.focus();
    else if (a === "back") {
      // First back to all your tiles. When you're already there, the only way back is out.
      if (query) setQuery(""); else if (filter !== "ALL") setFilter("ALL"); else if (document.activeElement?.id !== "search") return setLeaving(true);
      document.querySelector<HTMLElement>("[data-box]")?.focus();
    }
  };
  const playing = data.boxes.some((b) => b.running);
  const ask = playing ? undefined : data.backup.last?.ask?.find((a) => !later.includes(a.box + a.item.id) && data.boxes.some((b) => b.id === a.box));
  const answer = (on: boolean) => ask && attempt(api.backupChoose(ask.box, ask.item.id, on));
  const same = data.boxes.filter((b) => b.module?.elsewhere.length);
  // Not while syncing: a backup may be about to tell us.
  const unsorted = syncing ? [] : data.boxes.filter((b) => !b.on_shelf && !standalone(b) && !later.includes(b.id));
  // An app you already had. Keep the window open while it's busy: then it's no longer in this list.
  const had = data.boxes.find((b) => b.id === moving) ?? (syncing ? undefined : data.boxes.find((b) => b.installed && b.old && !b.old_asked && !b.busy));
  // Artwork, one app at a time, once nothing else is open.
  const unclear = syncing || !data.keys.sgdb ? undefined : data.boxes.find((b) => b.ask_art && !standalone(b) && !later.includes(`art:${b.id}`));
  const shown = openBox && data.boxes.find((b) => b.id === openBox.id);
  const collection = opened && data.collections.find((c) => c.id === opened.id), looking = shown || collection;
  return (
    <>
      {hero && <img src={fileUrl(hero)} alt="" className="absolute inset-x-0 top-0 h-3/5 w-full object-cover opacity-25 [mask-image:linear-gradient(#000,transparent)]" />}
      <Layer on={act} className="relative flex h-full flex-col">
        <TopBar {...{ query, setQuery, filter, setFilter }} openGear={setGear} />
        <main className="scroll flex-1 py-4">
          {data.boxes.every(standalone) ? (
            <div className="grid h-full place-content-center justify-items-center gap-4 text-center">
              <h1 className="text-3xl font-extrabold">Nothing here yet</h1>
              <p className="max-w-md text-dim">Press the gear at the top right and paste a link to a project on GitHub, GitLab or Codeberg. OpenClient downloads it and keeps it up to date.</p>
              <div className="flex flex-wrap justify-center gap-3">
                <Btn kind="main" data-first onClick={() => setGear("repos")}><Gear /> Add a repository</Btn>
                <Btn onClick={() => setRestore(true)}>{data.backup.folder ? "Browse your cloud" : "Restore a backup"}</Btn>
              </div>
            </div>
          ) : boxes.length === 0 ? <p className="pt-16 text-center text-dim">{query ? `Nothing matches "${query}".` : "No boxes in this filter."}</p> : (
            shelves.map((s) => <Shelf key={s.id} title={s.title} tiles={s.boxes} first={first} onFocus={setFocused} onOpen={(id) => (data.boxes.some((b) => b.id === id) ? setOpenBox({ id, tab: "overview" }) : setOpened({ id, edit: false }))} />)
          )}
        </main>
        <PromptBar mode={mode} back={query || filter !== "ALL" || gear || looking || restore ? "BACK" : "EXIT"} sort={SORTS[sort]} onAction={act} onSelect={() => (document.activeElement as HTMLElement | null)?.click()} />
      </Layer>
      {gear && <RepoDrawer start={gear} onClose={() => setGear(null)} />}
      {leaving && <Exit mode={mode} onClose={() => setLeaving(false)} />}
      {restore && <RestoreOrBrowse onClose={() => setRestore(false)} />}
      {collection && <CollectionView key={collection.id} collection={collection} start={opened!.edit} onOpen={(id, tab) => setOpenBox({ id, tab })} onClose={() => setOpened(null)} />}
      {shown && <BoxModal key={shown.id} box={shown} start={openBox!.tab} onClose={() => setOpenBox(null)} />}
      {failed && (
        <Confirm title={`${failed.name} didn't start properly`} yes="Go back a version" onClose={() => set({ failed: null })} onYes={async () => { if (await attempt(api.rollback(failed.id).then(() => true))) toast("Went back to the previous version"); }}>
          <p>It closed with an error right after starting. You can go back to the version you had before the update. Your saves come along, and this version is skipped until a newer one is out.</p>
        </Confirm>
      )}
      {data.containedChoice && (
        <Dialog title="Apps now keep their files in their own folder" onClose={() => attempt(api.containedChoice(false))}>
          <p className="text-dim">New apps store their saves and settings in OpenClientApps, instead of in Documents or AppData. You already played these: {data.boxes.filter((b) => b.installed && !b.contained).map((b) => b.name).join(", ")}.</p>
          <p className="text-dim">Switch them too? They start fresh in their new folder. Your old files stay where they are, and you can switch back per app in its Settings.</p>
          <div className="flex flex-wrap justify-end gap-3">
            <Btn data-first onClick={() => attempt(api.containedChoice(false))}>Leave them as they are</Btn>
            <Btn kind="main" onClick={() => attempt(api.containedChoice(true))}>Switch them too</Btn>
          </div>
        </Dialog>
      )}
      {ask && (
        <Dialog key={ask.box + ask.item.id} title={`Back up "${ask.item.title}"?`} onClose={() => setLater((l) => [...l, ask.box + ask.item.id])}>
          <p className="text-dim">This is new in {ask.name} and it's {size(ask.item.size)}. If you say yes, everything that's added to it later goes along without asking again.</p>
          <div className="flex flex-wrap justify-end gap-3">
            <Btn onClick={() => setLater((l) => [...l, ask.box + ask.item.id])}>Ask me later</Btn>
            <Btn onClick={() => answer(false)}>No</Btn>
            <Btn kind="main" data-first onClick={() => answer(true)}>Back it up</Btn>
          </div>
        </Dialog>
      )}
      {!!same.length && !gear && !restore && !looking && !ask && !data.containedChoice && !playing && <LikeElsewhere boxes={same} />}
      {!!unsorted.length && !same.length && !gear && !restore && !looking && !ask && !data.containedChoice && !playing && <SortShelves boxes={unsorted} onClose={() => setLater((l) => [...l, ...unsorted.map((b) => b.id)])} />}
      {had && (moving || (!same.length && !unsorted.length && !gear && !restore && !looking && !ask && !data.containedChoice && !playing && !installing && !leaving)) && <Had key={had.id} box={had} onOpen={setMoving} />}
      {unclear && !had && !same.length && !unsorted.length && !gear && !restore && !looking && !ask && !data.containedChoice && !playing && !installing && !leaving && !question && !offer && !failed && <WhichOne key={unclear.id} box={unclear} later onClose={() => setLater((l) => [...l, `art:${unclear.id}`])} />}
      {installing && <InstallWhere box={installing} onClose={() => set({ install: null })} />}
      {question && (
        <Confirm title={question.title} yes={question.yes} onClose={() => question.answer(false)} onYes={() => question.answer(true)}>
          <p>{question.text}</p>
          {question.lines.length > 0 && <ul className="scroll max-h-48 text-sm break-all">{question.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
        </Confirm>
      )}
      {offer && (
        <Dialog wide title={`Run "${offer.title}"?`} onClose={() => set({ offer: null })} foot={<>
          <Btn data-first onClick={() => set({ offer: null })}>Cancel</Btn>
          <Btn kind="main" onClick={() => { set({ offer: null }); attempt(api.runScript(offer.sha256)); }}>Run in terminal</Btn>
        </>}>
          <p className="text-dim">{offer.from} wants to run this script. It opens in a terminal, where it may ask for your password. Read it first, and cancel if you're not sure.</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm break-all">
            <dt className="text-dim">From</dt><dd>{offer.url}</dd>
            <dt className="text-dim">SHA-256</dt><dd>{offer.sha256} <span className="text-dim">{offer.pinned ? "(matches the repo's expected hash)" : "(the repo gives no expected hash)"}</span></dd>
            <dt className="text-dim">Command</dt><dd>{offer.command}</dd>
          </dl>
          <pre data-f tabIndex={0} className="scroll max-h-64 rounded bg-[#0a0e14] p-3 text-xs whitespace-pre-wrap">{offer.content}</pre>
        </Dialog>
      )}
      {note && <div role="status" className={`fixed bottom-16 left-1/2 z-50 max-w-xl -translate-x-1/2 rounded break-words px-5 py-3 font-semibold whitespace-pre-line shadow-xl ${note.bad ? "bg-[#4a1f1c] text-[#ffd9d4]" : "bg-ink text-bg"}`}>{note.text}</div>}
      <Links />
      <Player />
      <ModuleHost boxes={data.boxes} />
    </>
  );
}
