// The Gear drawer: add and remove repositories, update everything, and store your API keys.
import { useRef, useState } from "react";
import { api, type Preview, type Repo } from "../api";
import { Layer } from "../input/input";
import { attempt, toast, useStore } from "../state/store";
import { Btn, Choice, Confirm, Row, size, TextField, Toggle } from "./ui";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-7"><h3 className="mb-2 text-lg font-bold">{title}</h3>{children}</section>;
}

function AddRepo() {
  const [input, setInput] = useState(""), [found, setFound] = useState<Preview | null>(null), [asset, setAsset] = useState(""), [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const run = async (job: () => Promise<void>) => { setBusy(true); await attempt(job()); setBusy(false); };
  const look = () => run(async () => {
    setFound(null);
    const p = await api.preview(input);
    setFound(p);
    if (p.mode === "bare") setAsset(p.suggested ?? "");
  });
  const add = () => run(async () => {
    await api.add(input, found?.mode === "bare" && asset && asset !== found.suggested ? asset : undefined);
    toast(`Added ${found!.title}`);
    setFound(null); setInput("");
    box.current?.focus(); // ready for the next one
  });
  return (
    <>
      <div className="flex gap-2">
        <input ref={box} data-f data-first className="field" placeholder="owner/repo or a github.com link" aria-label="GitHub repository" value={input} spellCheck={false}
          onChange={(e) => { setInput(e.target.value); setFound(null); }} onKeyDown={(e) => e.key === "Enter" && input.trim() && !busy && look()} />
        <Btn kind={found ? "" : "main"} disabled={busy || !input.trim()} onClick={look}>{busy && !found ? "Looking..." : "Look up"}</Btn>
      </div>
      {!found && <p className="mt-2 text-sm text-dim">To stay on one version or branch, add it after an @, like owner/repo@v1.2.</p>}
      {found?.mode === "bare" && (
        <div className="mt-3 rounded bg-raised/50 p-4">
          <p className="mb-2"><b>{found.title}</b> <span className="text-dim">newest release: {found.tag}</span></p>
          {!found.suggested && !asset && <p className="mb-2 text-warn">No file seems made for this computer. Pick one if you know which works.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Choice title="Which file should be downloaded?" value={asset} onPick={setAsset} options={found.assets.map((a) => ({ id: a.name, name: `${a.name} (${size(a.size)})` }))} />
            <Btn kind="main" disabled={busy || !asset} onClick={add}>{busy ? "Adding..." : "Add"}</Btn>
          </div>
        </div>
      )}
      {found?.mode === "manifest" && (
        <div className="mt-3 rounded bg-raised/50 p-4">
          <p className="mb-2"><b>{found.title}</b> <span className="text-dim">adds:</span></p>
          <ul className="mb-3 flex flex-col gap-1">
            {found.entries.map((e) => <li key={e.name} className={e.here ? "" : "opacity-50"}>{e.name} <span className="text-sm text-dim">{e.here ? e.description : "not for this system"}</span></li>)}
          </ul>
          <Btn kind="main" disabled={busy} onClick={add}>{busy ? "Adding..." : "Add"}</Btn>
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

export function RepoDrawer({ onClose }: { onClose: () => void }) {
  const data = useStore().data!;
  const [job, setJob] = useState(""), [remove, setRemove] = useState<Repo | null>(null);
  const updates = data.boxes.filter((b) => b.has_update);
  const run = async (name: string, work: () => Promise<string[]>, done: string) => {
    setJob(name);
    const problems = await attempt(work());
    setJob("");
    if (problems) problems.length ? toast(problems.join("\n"), true) : toast(done);
  };
  return (
    <div className="fixed inset-0 z-20 bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Layer on={(a) => (a === "back" || a === "menu") && onClose()} label="Repositories and settings" className="scroll absolute inset-y-0 right-0 w-full max-w-2xl bg-panel px-8 py-6 shadow-2xl">
        <div className="flex items-center justify-between"><h2 className="text-2xl font-bold">Repositories</h2><Btn onClick={onClose}>Close</Btn></div>
        <Section title="Add from GitHub"><AddRepo /></Section>

        <Section title="Updates">
          <Row title={updates.length ? `${updates.length} update${updates.length > 1 ? "s" : ""} ready` : "Everything is up to date"}
            hint={updates.map((b) => b.name).join(", ") || (data.lastCheck ? `Last checked ${new Date(data.lastCheck * 1000).toLocaleString()}` : "Not checked yet")}>
            <Btn disabled={!!job} onClick={() => run("check", () => api.check(), "Checked all repos")}>{job === "check" ? "Checking..." : "Check now"}</Btn>
            <Btn kind="main" disabled={!!job || !data.boxes.some((b) => b.installed)} onClick={() => run("all", api.updateAll, "Everything is up to date")}>{job === "all" ? "Updating..." : "Update All"}</Btn>
          </Row>
          <Row title="Check automatically" hint="When OpenClient starts, and every 6 hours after that"><Toggle label="Check automatically" on={data.checkOnStart} onChange={(on) => attempt(api.setCheckOnStart(on))} /></Row>
        </Section>

        <Section title="Your repositories">
          {data.repos.length === 0 && <p className="text-dim">None yet. Add your first one above.</p>}
          {data.repos.map((r) => (
            <Row key={r.id} title={r.title} hint={<>{r.owner}/{r.name}{r.git_ref && `@${r.git_ref}`}{r.error && <span className="block text-bad">{r.error}</span>}</>}>
              <Btn disabled={!!job} onClick={() => run(r.id, () => api.check(r.id), `Refreshed ${r.title}`)}>{job === r.id ? "Refreshing..." : "Refresh"}</Btn>
              <Btn onClick={() => setRemove(r)}>Remove</Btn>
            </Row>
          ))}
        </Section>

        <Section title="Keys">
          <Key which="sgdb" has={data.keys.sgdb} title="SteamGridDB API key" hint="For cover art. Get a free one at steamgriddb.com/profile/preferences/api" />
          <Key which="github" has={data.keys.github} title="GitHub token (optional)" hint="Only needed with many repos. It raises the limit from 60 to 5,000 checks per hour. A token without any permissions is enough." />
        </Section>
      </Layer>
      {remove && (
        <Confirm title={`Remove ${remove.title}?`} yes="Remove and delete" onClose={() => setRemove(null)} onYes={async () => { if ((await attempt(api.removeRepo(remove.id))) !== undefined) toast(`Removed ${remove.title}`); }}>
          <p>This deletes the apps that came from it, their artwork, and any saves they keep inside their own folder. It can't be undone.</p>
        </Confirm>
      )}
    </div>
  );
}
