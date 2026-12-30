import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, fileUrl, type ArtKind, type Box, type Game, type Image } from "../api";
import { attempt, useStore } from "../state/store";
import { Btn, Dialog, Row, Toggle } from "./ui";
import { WhichOne } from "./WhichOne";

const KINDS: [ArtKind, string, string][] = [["grid", "Cover", "aspect-[2/3]"], ["hero", "Banner", "aspect-[3/1]"], ["logo", "Logo", "aspect-[2/1]"], ["icon", "Icon", "aspect-square"]];
const TINTS = [null, "#1f4e79", "#5b2a86", "#7a1f3d", "#8a4b12", "#1f6b45", "#3a4654"];

/** Pictures from SteamGridDB. `game`: the one it is there, if we know. `onPick` gives false if it failed. */
export function Picker({ name, game: known, kind, onPick, onClose }: { name: string; game: number | null; kind: ArtKind; onPick: (url: string, game: number) => Promise<boolean | undefined>; onClose: () => void }) {
  const [query, setQuery] = useState(name), [games, setGames] = useState<Game[]>([]), [game, setGame] = useState<number | null>(known);
  const [images, setImages] = useState<Image[] | null>(null);
  const search = async () => { const g = await attempt(api.artSearch(query)); if (g) { setGames(g); if (g[0]) setGame(g[0].id); else setImages([]); } };
  useEffect(() => { if (game === null) search(); }, []);
  useEffect(() => {
    if (game === null) return;
    let stale = false; // ignore an old answer that arrives after you picked another game
    setImages(null);
    attempt(api.artImages(game, kind)).then((x) => !stale && setImages(x ?? []));
    return () => { stale = true; };
  }, [game, kind]);
  const [, title, shape] = KINDS.find((k) => k[0] === kind)!;
  return (
    <Dialog wide title={`Choose a ${title.toLowerCase()}`} onClose={onClose}>
      <div className="flex gap-2">
        <input data-f className="field" aria-label="Game name" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} />
        <Btn data-first onClick={search}>Search</Btn>
      </div>
      {games.length > 1 && <div className="flex flex-wrap gap-2">{games.slice(0, 8).map((g) => <Btn key={g.id} onClick={() => setGame(g.id)} className={g.id === game ? "text-accent" : ""}>{g.name}</Btn>)}</div>}
      {images === null ? <p className="text-dim">Loading...</p> : images.length === 0 && <p className="text-dim">SteamGridDB has no {title.toLowerCase()} for this. Try another name.</p>}
      <div className={`grid gap-4 p-1 ${kind === "hero" ? "grid-cols-2" : "grid-cols-3 md:grid-cols-5"}`}>
        {images?.slice(0, 40).map((i) => (
          <button key={i.id} data-f type="button" aria-label={`${title} ${i.id}`} className={`${shape} overflow-hidden rounded bg-raised`}
            onClick={async () => { if (await onPick(i.url, game!)) onClose(); }}>
            <img src={i.thumb} alt="" loading="lazy" className={`size-full ${kind === "grid" || kind === "hero" ? "object-cover" : "object-contain"}`} />
          </button>
        ))}
      </div>
    </Dialog>
  );
}

export function AppearanceTab({ box }: { box: Box }) {
  const { data } = useStore();
  const [pick, setPick] = useState<ArtKind | null>(null), [which, setWhich] = useState(false);
  const a = box.appearance, save = (patch: Partial<typeof a>) => attempt(api.edit(box.id, { appearance: { ...a, ...patch } }));
  const own = async (kind: ArtKind) => {
    const path = await open({ multiple: false, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "ico"] }] });
    if (typeof path === "string") attempt(api.artSet(box.id, kind, { path }));
  };
  const key = data!.keys.sgdb;
  return (
    <>
      <Row title="Automatic artwork" hint={key ? box.no_art ? "You chose the default box. Look again?" : "Choose which one it is on SteamGridDB, and it gets all artwork at once" : "Add your SteamGridDB API key in the Gear menu to use this"}>
        <Btn disabled={!key} onClick={() => setWhich(true)}>Find artwork</Btn>
      </Row>
      {KINDS.map(([kind, title]) => (
        <Row key={kind} title={title} hint={box.artwork[kind] ? <img src={fileUrl(box.artwork[kind]!)} alt="" className="mt-1 h-14 max-w-40 rounded object-contain object-left" /> : "Not set"}>
          <Btn disabled={!key} onClick={() => setPick(kind)}>SteamGridDB</Btn>
          <Btn onClick={() => own(kind)}>Own image</Btn>
          {box.artwork[kind] && <Btn onClick={() => attempt(api.artSet(box.id, kind, {}))}>Clear</Btn>}
        </Row>
      ))}
      {box.shortcut && (
        <Row title="Show the title on the cover" hint={box.artwork.grid ? "Turn this off if the cover already has the name on it" : "Counts once you choose a cover. Without one, the title always shows"}>
          <Toggle label="Show the title on the cover" on={a.show_title} onChange={(show_title) => save({ show_title })} />
        </Row>
      )}
      <Row title="Card tint">
        {TINTS.map((t) => (
          <button key={t ?? "none"} data-f type="button" aria-label={t ? `Tint ${t}` : "No tint"} aria-pressed={a.tint === t} onClick={() => save({ tint: t })}
            className="grid size-9 place-items-center rounded-full bg-raised font-bold" style={t ? { background: t } : undefined}>{a.tint === t ? "✓" : t ? "" : "–"}</button>
        ))}
      </Row>
      <Row title="Card corners">{[[0, "Square"], [6, "Soft"], [18, "Round"]].map(([r, n]) => <Btn key={n} className={a.radius === r ? "text-accent" : ""} onClick={() => save({ radius: r as number })}>{n}</Btn>)}</Row>
      <Row title="Show badges on the card"><Toggle label="Show badges" on={a.show_badges} onChange={(show_badges) => save({ show_badges })} /></Row>
      {which && <WhichOne box={box} onClose={() => setWhich(false)} />}
      {pick && <Picker name={box.sgdb_name} game={box.sgdb_id} kind={pick} onPick={(url, game) => attempt(api.artSet(box.id, pick, { url, game }).then(() => true))} onClose={() => setPick(null)} />}
    </>
  );
}
