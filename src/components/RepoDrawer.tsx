// The Gear drawer: repositories, storage locations, backup, sounds, and OpenClient itself.
import { useRef, useState } from "react";
import { api, fullName, place, type Preview, type Repo, type ShelfId, type State } from "../api";
import { Layer } from "../input/input";
import { attempt, toast, useStore } from "../state/store";
import { BackupTab } from "./Backup";
import { ChangelogTab } from "./Changelog";
import { StorageTab } from "./Folders";
import { AddOwn } from "./OwnApp";
import { RemoveRepo } from "./RemoveRepo";
import { PickShelf } from "./Shelf";
import { StartMenuTab } from "./StartMenu";
import { ModuleBrowser, ModulesTab } from "./Modules";
import { Bar, Btn, Choice, fileName, Row, size, TextField, Toggle } from "./ui";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-7"><h3 className="mb-2 text-lg font-bold">{title}</h3>{children}</section>;
}

const offers = (modules: number, apps: number) => [modules && `${modules} module${modules > 1 ? "s" : ""}`, apps && `a list of ${apps} app${apps > 1 ? "s" : ""} and games`].filter(Boolean).join(" and ") || "nothing in it yet";

function AddRepo({ browse }: { browse: (repo: string) => void }) {
  const [input, setInput] = useState(""), [found, setFound] = useState<Preview | null>(null), [asset, setAsset] = useState(""), [busy, setBusy] = useState(false);
  const [shelf, setShelf] = useState<ShelfId | null>(null), [failed, setFailed] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const run = async (job: () => Promise<void>) => { setBusy(true); await attempt(job()); setBusy(false); };
  const look = () => run(async () => {
    setFound(null);
    // Another site may block OpenClient. Then you can still go there yourself.
    const p = await api.preview(input).catch((e) => { setFailed(/^(https?:\/\/)?[^/]+\.[^/]+\/./i.test(input.trim())); throw e; });
    setFound(p);
    if (p.mode === "bare") { setAsset(p.suggested ?? ""); setShelf(p.shelf); }
  });
  const add = () => run(async () => {
    await api.add(input, found?.mode === "bare" && asset && asset !== found.suggested ? asset : undefined, undefined, (found?.mode === "bare" && shelf !== found.shelf && shelf) || undefined);
    toast(`Added ${found!.title}`);
    if (found?.mode === "manifest") browse(found.id);
    setFound(null); setInput("");
    box.current?.focus(); // ready for the next one
  });
  return (
    <>
      <div className="flex gap-2">
        <input ref={box} data-f data-first className="field" placeholder="Paste a link to a project" aria-label="Link to a repository" value={input} spellCheck={false}
          onChange={(e) => { setInput(e.target.value); setFound(null); setFailed(false); }} onKeyDown={(e) => e.key === "Enter" && input.trim() && !busy && look()} />
        <Btn kind={found ? "" : "main"} disabled={busy || !input.trim()} onClick={look}>{busy && !found ? "Looking..." : "Look up"}</Btn>
      </div>
      {!found && failed && <Btn className="mt-3" onClick={() => attempt(api.openPage(input))}>Open the project's page</Btn>}
      {!found && <p className="mt-2 text-sm text-dim">Works with GitHub, GitLab, Codeberg, and sites that projects run themselves with Forgejo, Gitea or GitLab. For GitHub, owner/repo is enough. To stay on one version or branch, add it after an @, like owner/repo@v1.2.</p>}
      {found?.mode === "bare" && (
        <div className="mt-3 rounded bg-raised/50 p-4">
          <p className="mb-2"><b>{found.title}</b> <span className="text-dim">from {found.site ?? "GitHub"}, newest release: {found.tag}</span></p>
          {!found.suggested && !asset && <p className="mb-2 text-warn">No file seems made for this computer. Pick one if you know which works.</p>}
          <div className="mb-3 flex flex-wrap items-center gap-3"><span>What is it?</span><PickShelf value={shelf} onPick={setShelf} /></div>
          <div className="flex flex-wrap items-center gap-2">
            <Choice title="Which file should be downloaded?" value={asset} onPick={setAsset} options={found.assets.map((a) => ({ id: a.name, name: fileName(a) }))} />
            <Btn kind="main" disabled={busy || !asset || !shelf} onClick={add}>{busy ? "Adding..." : "Add"}</Btn>
          </div>
        </div>
      )}
      {found?.mode === "manifest" && (
        <div className="mt-3 rounded bg-raised/50 p-4">
          <p className="mb-3"><b>{found.title}</b> <span className="text-dim">has {offers(found.entries.length, found.apps)}. {found.entries.length + found.apps > 1 && "After adding it, you pick the ones you want."}</span></p>
          <Btn kind="main" disabled={busy} onClick={add}>{busy ? "Adding..." : found.entries.length + found.apps === 1 ? "Add" : "Add and choose"}</Btn>
        </div>
      )}
    </>
  );
}

const PLACES: Record<string, string> = {
  keyring: "Saved in your system's keyring", removed: "Key removed",
  file: "No keyring was available, so the key is in a file in OpenClient's data folder",
};
function Key({ which, title, hint, has }: { which: "sgdb" | "github"; title: string; hint: string; has: boolean }) {
  const save = async (v: string) => { const p = await attempt(api.setKey(which, v)); if (p) toast(PLACES[p] ?? "Saved"); };
  return (
    <Row title={title} hint={hint}>
      {has ? <><span className="text-dim">Saved</span><Btn onClick={() => save("")}>Remove</Btn></> : <TextField label={title} value="" secret placeholder="Paste it here, then press Enter" onSave={save} />}
    </Row>
  );
}

const TABS = { repos: "Repositories", modules: "Modules", storage: "Storage", backup: "Backup", sound: "Sound", start: "Start menu", app: "OpenClient", changelog: "Changelog" };
export type GearTab = keyof typeof TABS;

function SoundTab({ data }: { data: State }) {
  const { on, volume, set } = data.sound;
  const packs = data.boxes.filter((b) => b.module?.enabled && Object.keys(b.module.def.sounds).length);
  // Save first, then play, so you hear the new setting.
  const change = (patch: Parameters<typeof api.setSound>[0]) => attempt(api.setSound(patch).then(() => api.playSound("select")));
  return (
    <>
      <Row title="Menu sounds"><Toggle label="Menu sounds" on={on} onChange={(on) => change({ on })} /></Row>
      <Row title="Volume" hint="In percent">{[25, 50, 70, 100].map((v) => <Btn key={v} className={v === volume ? "text-accent" : ""} aria-pressed={v === volume} onClick={() => change({ volume: v })}>{v}</Btn>)}</Row>
      <Row title="Sound set" hint="Modules can add their own">
        <Choice title="Which sounds?" value={packs.some((b) => b.id === set) ? set : ""} options={[{ id: "", name: "OpenClient" }, ...packs.map((b) => ({ id: b.id, name: b.name }))]} onPick={(set) => change({ set })} />
      </Row>
    </>
  );
}

function AppTab({ data }: { data: State }) {
  const { version, canUpdate, byHand, update } = data.app;
  const { progress } = useStore();
  const browser = data.boxes.find((b) => b.module?.def.links && b.installed) ?? data.boxes.find((b) => b.module?.def.links);
  const [job, setJob] = useState("");
  const p = progress.openclient, pct = p?.total ? Math.round((p.done / p.total) * 100) : 0;
  const check = async () => { setJob("check"); if (await attempt(api.appCheck().then(() => true))) toast("Checked for a new OpenClient"); setJob(""); };
  const steam = async (on: boolean) => { if (await attempt(api.setInSteam(on).then(() => true))) toast(on ? "Added. Restart Steam to see it." : "Removed. Restart Steam to see the change."); };
  const go = async () => { setJob("update"); await attempt(api.appUpdate()); setJob(""); };
  return (
    <>
      <Row title={update ? `${update.tag} is ready` : canUpdate ? "OpenClient is up to date" : "This copy was built from source"} hint={`You have ${version}`}>
        {canUpdate && !update && <Btn disabled={!!job} onClick={check}>{job ? "Checking..." : "Check now"}</Btn>}
        {update && <Btn kind="main" disabled={!!job} onClick={go}>{job === "update" && !byHand ? `Downloading ${pct}%` : byHand ? "Open the download page" : `Update and restart (${size(update.size)})`}</Btn>}
      </Row>
      {job === "update" && !byHand && p?.stage && <Bar p={p} />}
      {canUpdate && <Row title="Test versions" hint="Also offer builds of unfinished work. You get new things first, but they can break. Turn it off to go back to normal builds from the next one on."><Toggle label="Test versions" on={data.app.tests} onChange={(on) => attempt(api.setTestBuilds(on))} /></Row>}
      {browser && <Row title={`Open links with ${browser.name}`} hint="A browser that you can use with a controller. Turn it off to use your normal browser."><Toggle label={`Open links with ${browser.name}`} on={data.links} onChange={(on) => attempt(api.setLinks(on))} /></Row>}
      <Row title="Show in Discord what you play" hint="Your friends see the name and picture of what's open, and for how long. Nothing shows while you only look around in OpenClient. You can hide one app in its own settings."><Toggle label="Show in Discord what you play" on={data.discord} onChange={(on) => attempt(api.setDiscord(on))} /></Row>
      {data.steam.names !== null && data.steam.found && <Row title="Show in Steam what you play" hint="For games that you gave their own place in Steam, with Add to Steam in their settings. Steam then starts them, so your friends there see the name. That can take a few seconds longer, and only works while Steam is open."><Toggle label="Show in Steam what you play" on={data.steam.names} onChange={(on) => attempt(api.setSteamNames(on))} /></Row>}
      <Row title="Show in Steam" hint={data.steam.found || data.steam.on ? "Adds OpenClient to your Steam library as a non-Steam game, with its own artwork. Turn this off to remove it, because OpenClient puts it back if you delete it in Steam." : "Steam wasn't found on this computer. Log in to Steam once, then come back."}>
        {(data.steam.found || data.steam.on) && <Toggle label="Show in Steam" on={data.steam.on} onChange={steam} />}
      </Row>
      {data.steam.layer !== null && data.steam.found && <Row title="Steam's menu over OpenClient" hint="Lets the Steam button open Steam's menu while you're in OpenClient, if you started it from Steam. This is new: turn it off if something looks wrong. It counts from the next start."><Toggle label="Steam's menu over OpenClient" on={data.steam.layer} onChange={(on) => attempt(api.setSteamLayer(on))} /></Row>}
      <p className="mt-3 text-sm text-dim">{!canUpdate ? "Get the new code with git, then build it again." : byHand ? "You installed OpenClient as a system package, so download the new .deb and install it the same way." : "OpenClient closes, replaces itself and starts again. Your apps and settings stay."}</p>
    </>
  );
}

export function RepoDrawer({ onClose, start }: { onClose: () => void; start: GearTab }) {
  const data = useStore().data!;
  const [tab, setTab] = useState(start);
  const names = (Object.keys(TABS) as GearTab[]).filter((t) => t !== "start" || data.steam.startMenu);
  const step = (n: number) => setTab(names[(names.indexOf(tab) + n + names.length) % names.length]);
  const [job, setJob] = useState(""), [remove, setRemove] = useState<Repo | null>(null);
  const updates = data.boxes.filter((b) => b.has_update);
  const [browse, setBrowse] = useState<string | null>(null); // "" = everything, starting with the apps
  const own = data.repos.filter((r) => r.mode === "local"), repos = data.repos.filter((r) => r.mode !== "local");
  const run = async (name: string, work: () => Promise<string[]>, done: string) => {
    setJob(name);
    const problems = await attempt(work());
    setJob("");
    if (problems) problems.length ? toast(problems.join("\n"), true) : toast(done);
  };
  return (
    <div className="fixed inset-0 z-20 bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer on={(a) => { if (a === "back" || a === "menu") onClose(); else if (a === "filter") step(1); else if (a === "filterBack") step(-1); }} label="Repositories and settings" className="scroll absolute inset-y-0 right-0 w-full max-w-2xl bg-panel px-8 py-6 shadow-2xl">
        <div className="flex items-center justify-between"><h2 className="text-2xl font-bold">{TABS[tab]}</h2><Btn onClick={onClose}>Close</Btn></div>
        <div role="tablist" className="mt-4 -ml-2 flex flex-wrap gap-0.5 border-b border-line pb-2">
          {names.map((t) => <button key={t} data-f type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)} className={`rounded px-2 py-1.5 font-semibold ${t === tab ? "text-accent" : "text-dim focus:text-ink"}`}>{TABS[t]}{(t === "app" && data.app.update) || (t === "modules" && data.boxes.some((b) => b.module?.changed)) ? " •" : ""}</button>)}
        </div>
        {tab !== "repos" && <div className="pt-5">{tab === "modules" ? <ModulesTab data={data} /> : tab === "storage" ? <StorageTab data={data} /> : tab === "backup" ? <BackupTab data={data} /> : tab === "sound" ? <SoundTab data={data} /> : tab === "start" ? <StartMenuTab found={data.steam.found} /> : tab === "changelog" ? <ChangelogTab data={data} /> : <AppTab data={data} />}</div>}
        {tab === "repos" && <>
        <Section title="Add from a Git site"><AddRepo browse={setBrowse} /><Btn className="mt-3" onClick={() => setBrowse("")}>Search for apps and games</Btn></Section>
        <Section title="Your own games and apps">
          <AddOwn data={data} />
          {own.map((r) => <Row key={r.id} title={r.title} hint={<span className="break-all">{data.boxes.find((b) => b.id === r.id)?.program ?? (data.boxes.find((b) => b.id === r.id)?.installed ? (data.boxes.find((b) => b.id === r.id)!.moved_in ? "In OpenClient's folder" : "A copy from your backup") : "Not on this computer yet")}</span>}><Btn onClick={() => setRemove(r)}>Remove</Btn></Row>)}
        </Section>

        <Section title="Updates">
          <Row title={updates.length ? `${updates.length} update${updates.length > 1 ? "s" : ""} ready` : "Everything is up to date"}
            hint={updates.map((b) => b.name).join(", ") || (data.lastCheck ? `Last checked ${new Date(data.lastCheck * 1000).toLocaleString()}` : "Not checked yet")}>
            <Btn disabled={!!job} onClick={() => run("check", () => api.check(), "Checked all repos")}>{job === "check" ? "Checking..." : "Check now"}</Btn>
            <Btn kind="main" disabled={!!job || !data.boxes.some((b) => b.installed)} onClick={() => run("all", api.updateAll, "Everything is up to date")}>{job === "all" ? "Updating..." : "Update All"}</Btn>
          </Row>
          <Row title="Check automatically" hint="When OpenClient starts, and every 6 hours after that"><Toggle label="Check automatically" on={data.checkOnStart} onChange={(on) => attempt(api.setCheckOnStart(on))} /></Row>
        </Section>

        <Section title="Your repositories">
          {repos.length === 0 && <p className="text-dim">None yet. Add your first one above.</p>}
          {data.boxes.filter((b) => b.source && b.id !== b.repo_id).map((b) => (
            // Apps that came with a side repo. They're ordinary repos too, so they belong in this list.
            <Row key={b.id} title={b.name} hint={<>{place(b.source!)}<span className="block">{b.module ? "With a module from" : "From"} {data.repos.find((r) => r.id === b.repo_id)?.title}</span></>}>
              <Btn disabled={!!job} onClick={() => run(b.id, () => api.check(b.repo_id), `Refreshed ${b.name}`)}>{job === b.id ? "Refreshing..." : "Refresh"}</Btn>
            </Row>
          ))}
          {repos.map((r) => (
            <Row key={r.id} title={r.title} hint={<>{place(fullName(r))}{r.error && <span className="block text-bad">{r.error}</span>}</>}>
              <Btn disabled={!!job} onClick={() => run(r.id, () => api.check(r.id), `Refreshed ${r.title}`)}>{job === r.id ? "Refreshing..." : "Refresh"}</Btn>
              {r.entries.length + r.apps.length > 0 && <Btn onClick={() => setBrowse(r.id)}>Browse</Btn>}
              <Btn onClick={() => setRemove(r)}>Remove</Btn>
            </Row>
          ))}
        </Section>

        <Section title="Keys">
          <Key which="sgdb" has={data.keys.sgdb} title="SteamGridDB API key" hint="For cover art. Get a free one at steamgriddb.com/profile/preferences/api" />
          <Key which="github" has={data.keys.github} title="GitHub token (optional)" hint="Only needed with many repos. It raises the limit from 60 to 5,000 checks per hour. A token without any permissions is enough." />
        </Section>
        </>}
      </Layer>
      {browse !== null && <ModuleBrowser data={data} repo={browse || undefined} apps={!browse} onClose={() => setBrowse(null)} />}
      {remove && <RemoveRepo {...remove} onClose={() => setRemove(null)} />}
    </div>
  );
}
