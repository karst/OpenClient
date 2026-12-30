// The "In your cloud" list: everything in your backup that you can download here. Nothing is chosen for you.
// You see it when you restore a backup, and later from Settings > Backup.
import { useEffect, useState } from "react";
import { api, type Backup, type State } from "../api";
import { latestSave, playtime } from "../format";
import { attempt, toast, useStore } from "../state/store";
import { addLocation } from "./Folders";
import { locate } from "./OwnApp";
import { Btn, Choice, Dialog, Row, size, Toggle } from "./ui";

type Game = NonNullable<Backup["games"]>[number];
const gameKey = (g: Game) => `${g.box}/${g.path}`;
const flip = (all: string[], key: string, on: boolean) => (on ? [...all, key] : all.filter((x) => x !== key));

/** Opens the list of the backup that this computer already uses. */
export function BrowseCloud({ folder, onClose }: { folder: string; onClose: () => void }) {
  const [backup, setBackup] = useState<Backup | null>(null);
  useEffect(() => { attempt(api.backupInspect(folder)).then((b) => (b ? setBackup(b) : onClose())); }, [folder]);
  if (backup?.found) return <CloudList folder={folder} first={backup} connected onClose={onClose} />;
  return <Dialog title="In your cloud" onClose={onClose}><p data-f data-first tabIndex={0} className="text-dim">{backup ? "There's nothing in your backup yet." : "Looking what's there..."}</p></Dialog>;
}

/** `connected`: this computer already uses this backup. If not, the button at the bottom starts that too. */
export function CloudList({ folder, first, connected, onClose }: { folder: string; first: Backup; connected?: boolean; onClose: () => void }) {
  const data = useStore().data!;
  const [backup, setBackup] = useState(first), [linked, setLinked] = useState(!!connected), [job, setJob] = useState("");
  const [apps, setApps] = useState<string[]>([]), [games, setGames] = useState<string[]>([]), [where, setWhere] = useState<Record<string, string>>({});
  const box = (id: string) => data.boxes.find((b) => b.id === id);
  const list = backup.apps ?? [], all = backup.games ?? [];
  const picked = all.filter((g) => games.includes(gameKey(g))), count = apps.length + picked.length;
  const refresh = async () => { const b = await attempt(api.backupInspect(folder)); if (b?.found) setBackup(b); return b; };

  const run = async () => {
    setJob(linked ? "Getting your apps..." : "Reading your backup...");
    const chosen = list.filter((a) => apps.includes(a.id));
    const failed: string[] = [];
    try {
      const missing = chosen.filter((a) => !box(a.id)).map((a) => a.id);
      if (missing.length) await api.cloudWant(missing);
      if (!linked) { await api.backupSet(folder); setLinked(true); } else if (missing.length) await api.backupNow();
    } catch (e) { toast(String(e), true); return setJob(""); }
    const later: string[] = [];
    for (const [i, a] of chosen.entries()) {
      // Not from a Git site. Use the copy of the whole program if there is one, or ask where it is.
      if (a.own) {
        setJob(`Setting up ${a.name}...`);
        if (a.program != null) await api.programGet(a.id, where[a.id] ?? data.libraryDefault).catch((e) => failed.push(`${a.name}: ${e}`));
        else if (!(await locate(a, data.os))) later.push(a.name);
        continue;
      }
      setJob(`Installing ${a.name} (${i + 1} of ${chosen.length})...`);
      await api.install(a.id, where[a.id] ?? data.libraryDefault).catch((e) => failed.push(`${a.name}: ${e}`));
    }
    // These go on in the background, one after another.
    for (const g of picked) await api.cloudGame(g.box, g.path).catch((e) => failed.push(`${g.path}: ${e}`));
    setApps([]);
    setGames([]);
    if (failed.length) toast(failed.join("\n"), true);
    else if (later.length) toast(`Open ${later.join(" and ")} on your main page to say where the program is.`);
    else toast(picked.length ? "Your games are downloading. The icon next to the gear shows how far it is" : chosen.length ? "Your apps are here" : "Your backup is connected");
    // An app that just arrived may have games in the cloud too. Then stay, so you can choose those.
    const now = failed.length || chosen.some((a) => all.some((g) => g.box === a.id)) ? await refresh() : null;
    setJob("");
    if (!now) onClose();
  };

  return (
    <Dialog wide title="In your cloud" onClose={() => !job && onClose()} foot={<>
      <span className="mr-auto self-center text-dim">{count ? `${count} chosen${picked.length ? `, ${size(picked.reduce((n, g) => n + g.size, 0))} of games` : ""}` : "Nothing chosen"}</span>
      {!job && data.libraries.length === 1 && <Btn onClick={addLocation}>Add a location</Btn>}
      {!job && <Btn onClick={onClose}>{linked ? "Close" : "Cancel"}</Btn>}
      <Btn kind="main" disabled={!!job || (linked && !count)} onClick={run}>{job || (count || linked ? "Download chosen" : "Continue without downloads")}</Btn>
    </>}>
      <p className="text-dim">From {backup.devices?.map((d) => d.name).join(", ")}. Choose what you want on this computer. The rest stays in your cloud, and you can get it later in Settings &gt; Backup. The saves of an app come along by themselves.</p>
      {!!list.length && <h3 className="font-bold">Apps</h3>}
      <div>
        {list.map((a, i) => (
          <Row key={a.id} title={a.name} hint={`${a.own ? (a.program != null ? `Your own ${a.program_from === "flash" ? "Flash game" : a.program_from === "windows" ? (data.os === "linux" ? "Windows app, starts with Proton" : "Windows app") : "app"}, ${size(a.program)}. ` : "Your own app. It isn't in the cloud, so you choose where it is on this computer. ") : ""}${playtime(a.playtime)}, ${a.saves ? `${a.saves} save files (${size(a.size)})${a.latest_save ? `. Latest save: ${latestSave(a.latest_save)}` : ""}` : "no saves"}`}>
            {box(a.id)?.installed ? <span className="text-dim">Already installed</span> : <>
              {apps.includes(a.id) && (!a.own || a.program != null) && data.libraries.length > 1 && <Choice title={`Where should ${a.name} go?`} value={where[a.id] ?? data.libraryDefault} options={data.libraries.map((l) => ({ id: l.id, name: l.path }))} onPick={(id) => setWhere((w) => ({ ...w, [a.id]: id }))} />}
              <Toggle first={i === 0} label={`Download ${a.name}`} on={apps.includes(a.id)} onChange={(on) => !job && setApps((x) => flip(x, a.id, on))} />
            </>}
          </Row>
        ))}
      </div>
      {[...new Set(all.map((g) => g.box))].map((id) => (
        <Games key={id} id={id} name={box(id)?.name ?? list.find((a) => a.id === id)?.name ?? id} games={all.filter((g) => g.box === id)} state={backup.needs?.[id]} data={data}
          chosen={games} onChoose={(k, on) => !job && setGames((x) => flip(x, k, on))} onFolder={async () => { if (await attempt(api.cloudGamesFolder(id))) await refresh(); }} />
      ))}
      {!list.length && !all.length && <p className="text-dim">There are no apps or games in this backup.</p>}
    </Dialog>
  );
}

/** The games and ROMs of one app. That app has to be ready before they can come here, so say what's missing. */
function Games({ id, name, games, state, data, chosen, onChoose, onFolder }: { id: string; name: string; games: Game[]; state?: { need: string; here: string[] }; data: State; chosen: string[]; onChoose: (key: string, on: boolean) => void; onFolder: () => void }) {
  const need = state?.need ?? "app", copying = data.boxes.find((b) => b.id === id)?.copying ?? [];
  return (
    <section>
      <h3 className="font-bold">Games and ROMs for {name}</h3>
      {need === "app" && <p className="mt-1 text-sm text-warn">Download {name} first. Then you can choose these.</p>}
      {need === "module" && <p className="mt-1 text-sm text-warn">Turn on the module of {name} first, in Settings &gt; Modules. Then come back here.</p>}
      {need === "folder" && <Row title={`Where should games for ${name} go?`} hint="Choose a folder first. Then you can choose your games"><Btn kind="main" onClick={onFolder}>Choose folder</Btn></Row>}
      {games.map((g) => (
        <Row key={g.path} title={g.path.split("/").pop()!} hint={size(g.size)}>
          {state?.here.includes(g.path) ? <span className="text-dim">Already here</span> : copying.includes(g.path) ? <span className="text-dim">Downloading...</span>
            : need ? <span className="text-dim">In your cloud</span> : <Toggle label={`Download ${g.path}`} on={chosen.includes(gameKey(g))} onChange={(on) => onChoose(gameKey(g), on)} />}
        </Row>
      ))}
    </section>
  );
}
