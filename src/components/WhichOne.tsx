// "Which one is it?" SteamGridDB is mostly about games, so for an app OpenClient can't always tell. Then you choose.
import { useEffect, useRef, useState } from "react";
import { api, type Box, type Game } from "../api";
import { attempt } from "../state/store";
import { Fallback } from "./BoxCard";
import { Btn, Dialog } from "./ui";

const MOST = 11; // with "None of these" that makes full rows

/** The first cover that SteamGridDB has for this one. */
function Cover({ game }: { game: Game }) {
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    let gone = false;
    // No message when this fails: you can still choose by name.
    api.artImages(game.id, "grid").then((x) => !gone && setSrc(x[0]?.thumb ?? null), () => !gone && setSrc(null));
    return () => { gone = true; };
  }, [game.id]);
  return src ? <img src={src} alt="" className="absolute inset-0 size-full object-cover" onError={() => setSrc(null)} />
    : <span className="absolute inset-0 grid place-items-center bg-raised p-2 text-center text-sm text-dim">{src === null ? "No cover" : "Loading..."}</span>;
}

/** `later`: OpenClient asks this itself, so you can also put it off. */
export function WhichOne({ box, later, onClose }: { box: Box; later?: boolean; onClose: () => void }) {
  const [query, setQuery] = useState(box.sgdb_name), [games, setGames] = useState<Game[] | null>(null), [asked, setAsked] = useState(box.sgdb_name);
  const [busy, setBusy] = useState(false);
  const best = useRef<HTMLButtonElement>(null), turn = useRef(0);
  const search = async (name: string) => {
    if (!name.trim()) return;
    const mine = ++turn.current; // ignore an old answer that arrives after a newer search
    setGames(null);
    const g = await attempt(api.artSearch(name.trim()));
    if (mine !== turn.current) return;
    setAsked(name.trim());
    setGames(g ?? []);
  };
  useEffect(() => { search(query); return () => { turn.current++; }; }, []);
  // Start at the best match, so it's usually one press. Not if you're already typing another name.
  useEffect(() => { if (games && !(document.activeElement instanceof HTMLInputElement)) best.current?.focus(); }, [games]);
  const choose = async (game: number | null) => {
    if (busy) return;
    setBusy(true);
    const ok = await attempt(api.artChoose(box.id, game).then(() => true));
    setBusy(false);
    if (ok) onClose();
  };
  const shown = games?.slice(0, MOST) ?? [], first = shown.some((g) => g.id === box.sgdb_id) ? box.sgdb_id : shown[0]?.id;
  const tile = "group flex min-w-0 flex-col gap-2 rounded text-left outline-offset-4";
  return (
    <Dialog wide title={`Which one is "${box.name}"?`} onClose={() => !busy && onClose()} foot={<Btn disabled={busy} onClick={onClose}>{later ? "Ask me later" : "Cancel"}</Btn>}>
      <p className="text-dim">Choose the one that fits, and it gets that cover, banner, logo and icon. You can change it later on its Appearance tab.</p>
      <div className="flex gap-2">
        <input data-f className="field" aria-label="Name to look for" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.currentTarget.blur(); search(query); } }} />
        <Btn data-first onClick={() => search(query)}>Search</Btn>
      </div>
      <p role="status" className="text-sm text-dim">{busy ? "Getting the artwork..." : !games ? "Looking on SteamGridDB..." : games.length ? `Found for "${asked}":` : `SteamGridDB has nothing for "${asked}". Try another name, or keep the default box.`}</p>
      <div className={`grid grid-cols-3 gap-5 p-1 md:grid-cols-6 ${busy ? "opacity-50" : ""}`}>
        {shown.map((g) => (
          <button key={g.id} ref={g.id === first ? best : undefined} data-f type="button" onClick={() => choose(g.id)} className={tile}>
            <span className="relative block aspect-[2/3] w-full overflow-hidden rounded"><Cover game={g} /></span>
            <span className="line-clamp-2 text-sm leading-tight font-semibold break-words">{g.name}</span>
          </button>
        ))}
        {games && (
          <button ref={shown.length ? undefined : best} data-f type="button" onClick={() => choose(null)} className={tile}>
            <span className="relative block aspect-[2/3] w-full overflow-hidden rounded"><Fallback box={box} /></span>
            <span className="text-sm leading-tight font-semibold">None of these</span>
          </button>
        )}
      </div>
    </Dialog>
  );
}
