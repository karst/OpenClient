// Collections: one cover for a whole series. The rules are in src-tauri/src/collections.rs and src/state/shelves.ts.
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, fileUrl, standalone, type Box, type Collection } from "../api";
import { Layer } from "../input/input";
import { inside, shelfOf, SHELVES } from "../state/shelves";
import { attempt, toast, useStore } from "../state/store";
import { Picker } from "./Appearance";
import { BoxCard, Cover, status } from "./BoxCard";
import { PickShelf } from "./Shelf";
import { Btn, Choice, Confirm, Dialog, Row, TextField, Toggle } from "./ui";

const howMany = (n: number, games = true) => `${n} ${games ? "game" : "item"}${n === 1 ? "" : "s"}`;

/** What's going on inside. "Installed" says little about a whole series, so that stays out. */
function news(boxes: Box[]) {
  const all = boxes.map(status), words = ["Working", "Starting", "Running", "Update available"];
  return words.map((w) => all.find((s) => s?.text === w)).find(Boolean) ?? null;
}

export function CollectionCard({ collection, boxes, first, onOpen, onFocus }: { collection: Collection; boxes: Box[]; first: boolean; onOpen: () => void; onFocus: () => void }) {
  const [broken, setBroken] = useState(false), s = news(boxes), count = howMany(boxes.length, shelfOf(collection, boxes) === "games");
  useEffect(() => setBroken(false), [collection.cover]);
  const own = collection.cover && !broken;
  return (
    <button data-f data-box={collection.id} data-first={first || undefined} type="button" onClick={onOpen} onFocus={onFocus} aria-label={`${collection.name}, collection, ${count}${s ? `, ${s.text}` : ""}`} className="card" style={{ borderRadius: 6 }}>
      {own ? <img src={fileUrl(collection.cover!)} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} />
        : boxes.length === 1 ? <Cover box={boxes[0]} />
        : <span className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-0.5 bg-bg">{boxes.slice(0, 4).map((b) => <span key={b.id} className="relative overflow-hidden"><Cover box={b} /></span>)}</span>}
      {!own && <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black via-black/85 to-transparent px-3 pt-12 pb-9 text-left leading-tight font-bold">{collection.name}</span>}
      <span className="absolute inset-x-2 bottom-2 flex flex-wrap gap-1 text-xs font-bold">
        <span className="rounded-sm bg-black/75 px-1.5 py-0.5">{count}</span>
        {s && <span className={`rounded-sm px-1.5 py-0.5 ${s.tone}`}>{s.text}</span>}
      </span>
    </button>
  );
}

/** An open collection. `start`: go straight to Edit. */
export function CollectionView({ collection, start, onOpen, onClose }: { collection: Collection; start: boolean; onOpen: (id: string, tab: string) => void; onClose: () => void }) {
  const boxes = inside(collection, useStore().data!.boxes);
  const [edit, setEdit] = useState(start), [focused, setFocused] = useState("");
  const none = !boxes.length && !edit;
  useEffect(() => { if (none) onClose(); }, [none]); // eslint-disable-line react-hooks/exhaustive-deps
  // Removed, so its cover is gone too? Then go on from a game, and not from whatever is closest.
  useEffect(() => () => {
    setTimeout(() => { if (!document.activeElement?.closest("[data-box]") && !document.querySelector('[role="dialog"]')) document.querySelector<HTMLElement>("[data-box][data-first]")?.focus(); }, 50);
  }, []);
  return (
    <div className="fixed inset-0 z-10 bg-black/60 p-[4vh_5vw]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer label={collection.name} className="mx-auto flex h-full max-w-6xl flex-col overflow-hidden rounded-lg bg-panel shadow-2xl"
        on={(a) => { if (a === "back") onClose(); else if ((a === "options" || a === "art") && boxes.some((b) => b.id === focused)) onOpen(focused, a === "art" ? "appearance" : "settings"); }}>
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-8 py-5">
          <h2 className="min-w-0 text-2xl font-extrabold break-words">{collection.name}</h2><span className="font-semibold text-dim">{boxes.length}</span>
          <span className="ml-auto flex gap-2"><Btn onFocus={() => setFocused("")} onClick={() => setEdit(true)}>Edit</Btn><Btn onFocus={() => setFocused("")} onClick={onClose}>Close</Btn></span>
        </div>
        <div className="scroll flex-1 px-8 py-6">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-6">
            {boxes.map((b, i) => <BoxCard key={b.id} box={b} first={i === 0} onFocus={() => setFocused(b.id)} onOpen={() => onOpen(b.id, "overview")} />)}
          </div>
        </div>
      </Layer>
      {edit && <EditCollection collection={collection} onClose={() => setEdit(false)} onRemoved={onClose} />}
    </div>
  );
}

export function EditCollection({ collection: c, onClose, onRemoved }: { collection: Collection; onClose: () => void; onRemoved?: () => void }) {
  const data = useStore().data!, boxes = inside(c, data.boxes);
  const [find, setFind] = useState(""), [pick, setPick] = useState(false), [order, setOrder] = useState(false), [remove, setRemove] = useState(false);
  // What's in it now comes first. Decided once, so nothing jumps away while you're choosing.
  const [then] = useState(() => new Set(boxes.map((b) => b.id)));
  const words = find.trim().toLowerCase();
  const all = data.boxes.filter((b) => !standalone(b) && b.name.toLowerCase().includes(words)).sort((a, b) => Number(then.has(b.id)) - Number(then.has(a.id)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const where = (b: Box) => {
    const other = b.collection !== c.id && data.collections.find((x) => x.id === b.collection);
    return other ? `Now in ${other.name}` : SHELVES.find((s) => s.id === (b.on_shelf ?? "games"))!.title;
  };
  const own = async () => {
    const path = await open({ multiple: false, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "ico"] }] });
    if (typeof path === "string") attempt(api.collectionCover(c.id, { path }));
  };
  return (
    <Dialog wide title={`Edit ${c.name}`} onClose={onClose} foot={<Btn kind="main" onClick={onClose}>Done</Btn>}>
      <div>
        <Row title="Name"><TextField label="Name of the collection" value={c.name} onSave={(name) => attempt(api.collectionChange(c.id, { name }))} /></Row>
        <Row title="Shelf" hint="Where it stands on your main page"><PickShelf value={shelfOf(c, boxes)} onPick={(shelf) => attempt(api.collectionChange(c.id, { shelf }))} /></Row>
        <Row title="Cover" hint={c.cover ? <img src={fileUrl(c.cover)} alt="" className="mt-1 h-20 rounded" /> : "Made of the first four games"}>
          <Btn disabled={!data.keys.sgdb} onClick={() => setPick(true)}>SteamGridDB</Btn>
          <Btn onClick={own}>Own image</Btn>
          {c.cover && <Btn onClick={() => attempt(api.collectionCover(c.id, {}))}>Clear</Btn>}
        </Row>
        <Row title="Order" hint={c.order.length ? "The way you put them" : "By name"}><Btn disabled={boxes.length < 2} onClick={() => setOrder(true)}>Change order</Btn></Row>
        <Row title="Remove this collection" hint="The games go back to the shelf. Nothing gets deleted"><Btn onClick={() => setRemove(true)}>Remove</Btn></Row>
      </div>
      <h3 className="pt-2 text-lg font-bold">What's in it <span className="text-sm font-semibold text-dim">{boxes.length}</span></h3>
      {data.boxes.length > 12 && <input data-f className="field" aria-label="Search" placeholder="Search" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />}
      <div>
        {all.map((b) => <Row key={b.id} title={b.name} hint={where(b)}><Toggle label={`${b.name} in ${c.name}`} on={b.collection === c.id} onChange={(on) => attempt(api.collectionPlace([b.id], on ? c.id : null))} /></Row>)}
        {!all.length && <p className="text-dim">Nothing found.</p>}
      </div>
      {pick && <Picker name={c.name} game={null} kind="grid" onPick={(url) => attempt(api.collectionCover(c.id, { url }).then(() => true))} onClose={() => setPick(false)} />}
      {order && <Order collection={c} boxes={boxes} onClose={() => setOrder(false)} />}
      {remove && (
        <Confirm title={`Remove ${c.name}?`} yes="Remove" onClose={() => setRemove(false)} onYes={async () => { if (await attempt(api.collectionRemove(c.id).then(() => true))) { onClose(); onRemoved?.(); } }}>
          <p>Its {howMany(boxes.length)} {boxes.length === 1 ? "goes" : "go"} back to the shelf. The games, their saves and their settings stay as they are.</p>
        </Confirm>
      )}
    </Dialog>
  );
}

function Order({ collection, boxes, onClose }: { collection: Collection; boxes: Box[]; onClose: () => void }) {
  const [ids, setIds] = useState(boxes.map((b) => b.id)), last = useRef("");
  const list = ids.flatMap((id) => boxes.filter((b) => b.id === id));
  const move = (i: number, by: -1 | 1) => {
    const next = list.map((b) => b.id);
    [next[i], next[i + by]] = [next[i + by], next[i]];
    last.current = `${list[i].id} ${by}`;
    setIds(next);
    attempt(api.collectionChange(collection.id, { order: next }));
  };
  // The row moved, so stay on its button.
  useEffect(() => { if (last.current) document.querySelector<HTMLElement>(`[data-move="${CSS.escape(last.current)}"]`)?.focus(); }, [ids]);
  return (
    <Dialog title={`Order of ${collection.name}`} onClose={onClose} foot={<Btn kind="main" onClick={onClose}>Done</Btn>}>
      <div>
        {list.map((b, i) => (
          <div key={b.id} className="flex items-center gap-3 border-b border-line py-2 last:border-0">
            <span className="w-6 text-right text-dim">{i + 1}</span><span className="min-w-0 flex-1 font-semibold break-words">{b.name}</span>
            <Btn data-move={`${b.id} -1`} disabled={i === 0} aria-label={`Move ${b.name} up`} onClick={() => move(i, -1)}>▲</Btn>
            <Btn data-first={i === 0 || undefined} data-move={`${b.id} 1`} disabled={i === list.length - 1} aria-label={`Move ${b.name} down`} onClick={() => move(i, 1)}>▼</Btn>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

/** In the settings of a game. */
export function PickCollection({ box }: { box: Box }) {
  const { boxes, collections } = useStore().data!;
  const [fresh, setFresh] = useState(false), [name, setName] = useState(""), [made, setMade] = useState("");
  const add = async () => {
    const id = await attempt(api.collectionAdd(name, [box.id]));
    if (id) { setFresh(false); setName(""); setMade(id); }
  };
  const there = collections.filter((c) => boxes.some((b) => b.collection === c.id)).sort((a, b) => a.name.localeCompare(b.name));
  const edit = collections.find((c) => c.id === made);
  return (
    <Row title="Collection" hint="Games in a collection share one cover on your main page">
      <Choice title={`Which collection is ${box.name} in?`} value={box.collection ?? "none"} options={[{ id: "none", name: "None" }, ...there, { id: "new", name: "New collection..." }]}
        onPick={(id) => { if (id === "new") return setFresh(true); if (id === (box.collection ?? "none")) return; attempt(api.collectionPlace([box.id], id === "none" ? null : id).then(() => toast(id === "none" ? `${box.name} is loose on the shelf again` : `${box.name} is in ${there.find((c) => c.id === id)!.name} now`))); }} />
      {fresh && (
        <Dialog title="New collection" onClose={() => setFresh(false)} foot={<><Btn onClick={() => setFresh(false)}>Cancel</Btn><Btn kind="main" disabled={!name.trim()} onClick={add}>Make it</Btn></>}>
          <p className="text-dim">{box.name} goes in it. After this you can choose which other games belong to it.</p>
          <input data-f data-first className="field" aria-label="Name of the collection" placeholder="Name" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && add()} />
        </Dialog>
      )}
      {edit && <EditCollection collection={edit} onClose={() => setMade("")} />}
    </Row>
  );
}
