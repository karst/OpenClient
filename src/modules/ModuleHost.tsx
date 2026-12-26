// Runs every enabled module in its own invisible, locked-down frame.
// sandbox="allow-scripts" means: it may run code, but can't touch our page, storage or windows.
import { useEffect, useRef } from "react";
import { api, origin, moduleUrl, type Box } from "../api";
import { current, set, toast, useStore, type Question } from "../state/store";
import { useSongOf } from "../state/music";
import { cleanUi } from "./ui";

const frames = new Map<string, HTMLIFrameElement>();

/** Tells a module that something happened, e.g. the user pressed one of its buttons. */
export function tell(id: string, event: string, data?: unknown) {
  frames.get(id)?.contentWindow?.postMessage({ type: "event", event, data }, "*");
}

export function ModuleHost({ boxes }: { boxes: Box[] }) {
  return <>{boxes.filter((b) => b.module?.enabled).map((b) => <Frame key={b.id + b.module!.code_sha256} box={b} />)}</>;
}

/** Puts a question on screen and waits for your answer. */
const ask = (question: Question) => new Promise<boolean>((answer) => set({ question: { ...question, answer: (yes) => { set({ question: null }); answer(yes); } } }));

/** Most requests go straight to Rust. The ones that need your approval stop here first. */
async function request(box: Box, method: string, params: Record<string, unknown>): Promise<unknown> {
  if (method === "ui.show") return void set({ show: { box: box.id, tile: String(params.tile ?? ""), tab: String(params.tab ?? "") } });
  // The name goes first, so a module can't pretend that OpenClient says it.
  if (method === "ui.notify") return toast(`${box.name}: ${String(params.text ?? "").slice(0, 500)}`, false, 8000);
  // Only for the app this module belongs to. You always get to confirm it.
  if (method === "ui.install") {
    if (box.installed) throw `${box.name} is already installed.`;
    if (!box.source) throw "This module doesn't belong to an app.";
    return void set({ install: box.id });
  }
  if (method === "fs.delete") {
    const paths = (Array.isArray(params.paths) ? params.paths : []).map(String).slice(0, 500);
    if (!paths.length) throw "\"paths\" is missing.";
    const yes = await ask({ title: paths.length === 1 ? "Delete this for good?" : `Delete these ${paths.length} for good?`, yes: "Delete", lines: paths, text: "This can't be undone, and it doesn't go to the recycle bin. If it's in your backup, your other computers delete it too at their next sync." });
    if (!yes) return false;
    await api.moduleDelete(box.id, String(params.root), paths);
    return true;
  }
  try { return await api.moduleRpc(box.id, method, params); } catch (e) {
    if (String(e) === "own-games") {
      const yes = await ask({
        title: "Copy games to your backup?", yes: "I understand, copy it", lines: [],
        text: "Only do this with games that you own and copied yourself. Storing them may be against the rules of your cloud service, like Google Drive, Dropbox or OneDrive. The service could block or delete the files, or limit your account. Never share this folder with anyone. Backing up games is at your own risk. OpenClient asks this once.",
      });
      if (!yes) return false;
      await api.agreeOwnGames();
      return api.moduleRpc(box.id, method, params);
    }
    if (String(e) === "no-ffmpeg") {
      const mac = current().data?.os === "macos";
      const yes = await ask({
        title: "Get FFmpeg?", yes: mac ? "Try again" : "Download FFmpeg", lines: [],
        text: "Your music has to be converted first, and the free program FFmpeg does that. It isn't on this computer yet. " + (mac
          ? "On a Mac you get it with Homebrew: open Terminal and type  brew install ffmpeg"
          : "OpenClient can download it from github.com/BtbN/FFmpeg-Builds. That's about 150 MB, only once. It stays in OpenClient's own folder."),
      });
      if (!yes) return null;
      if (!mac) await api.getFfmpeg(box.id);
      return api.moduleRpc(box.id, method, { ...params, again: true }); // with the files that you already picked
    }
    if (String(e) !== "untrusted" || method === "process.tool") throw e; // a helper can wait until you started the app once
    const yes = await ask({ title: `Run ${box.name}?`, yes: "Run it", lines: [], text: `This program was downloaded from ${origin(box)}. It can do anything on this computer that you can. Only run it if you trust that project. OpenClient asks this once per app.` });
    if (!yes) return false;
    await api.trust(box.id);
    return api.moduleRpc(box.id, method, params);
  }
}

function Frame({ box: now }: { box: Box }) {
  const ref = useRef<HTMLIFrameElement>(null), box = useRef(now);
  box.current = now;
  const { id, name } = now;
  useEffect(() => {
    const frame = ref.current!;
    frames.set(id, frame);
    const receive = async (e: MessageEvent) => {
      // The sender decides which module this is. A module can't pretend to be another one.
      if (e.source !== frame.contentWindow) return;
      const m = e.data;
      if (m?.type === "render") set((s) => ({ moduleUi: { ...s.moduleUi, [id]: cleanUi(m.ui) } }));
      else if (m?.type === "error") toast(`${name}: ${String(m.message).slice(0, 300)}`, true);
      else if (m?.type === "rpc") {
        const reply = await request(box.current, String(m.method), m.params ?? {}).then((value) => ({ value }), (error) => ({ error: String(error) }));
        frame.contentWindow?.postMessage({ type: "reply", id: m.id, ...reply }, "*");
      }
    };
    addEventListener("message", receive);
    frame.src = moduleUrl(id); // load only after we're listening
    return () => {
      removeEventListener("message", receive);
      frames.delete(id);
      set((s) => { const { [id]: _, ...moduleUi } = s.moduleUi; return { moduleUi }; });
    };
  }, [id, name]);
  // Let the module react when its settings, the installed app or the place of your backup change.
  const backup = useStore().data?.backup.folder;
  const signal = JSON.stringify([now.module!.settings, now.installed?.version, now.running, now.secrets, now.copying, now.busy, now.no_backup, now.touched, backup]);
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else tell(id, "refresh"); }, [id, signal]);
  // Which of its songs is playing, or null. Not how far it is: that would be twice a second.
  const song = useSongOf(id), quiet = useRef(true);
  useEffect(() => { if (song || !quiet.current) tell(id, "music", song ? JSON.parse(song) : null); quiet.current = !song; }, [id, song]);
  return <iframe ref={ref} sandbox="allow-scripts" title={name} aria-hidden tabIndex={-1} className="absolute size-0 border-0" />;
}
