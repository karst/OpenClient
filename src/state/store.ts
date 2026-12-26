// A tiny store: one object with everything the UI shows, and a hook that redraws when it changes.
import { follow, type Progress } from "./progress";
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type Offer, type State, type SyncStep } from "../api";
import { play } from "../sound";
import type { ModuleUi } from "../modules/ui";

type Store = {
  data: State | null;
  progress: Record<string, Progress>;
  logs: Record<string, string[]>;
  moduleUi: Record<string, ModuleUi>;
  toast: { text: string; bad: boolean; n: number } | null;
  offer: Offer | null;
  failed: { id: string; name: string } | null;
  syncing: SyncStep;
  /** The box we ask about: where should it be installed? */
  install: string | null;
  question: (Question & { answer: (yes: boolean) => void }) | null;
  /** A module wants you to see one of its tabs. */
  show: { box: string; tile: string; tab: string } | null;
};
export type Question = { title: string; text: string; yes: string; lines: string[] };

let store: Store = { data: null, progress: {}, logs: {}, moduleUi: {}, toast: null, offer: null, failed: null, syncing: false, question: null, install: null, show: null };
const watchers = new Set<() => void>();

export function set(patch: Partial<Store> | ((s: Store) => Partial<Store>)) {
  store = { ...store, ...(typeof patch === "function" ? patch(store) : patch) };
  watchers.forEach((w) => w());
}
/** What it holds right now, for code outside a component. */
export const current = () => store;
export const useStore = () => useSyncExternalStore((w) => (watchers.add(w), () => watchers.delete(w)), () => store);

let n = 0;
export function toast(text: string, bad = false, ms = bad ? 9000 : 4000) {
  const mine = ++n;
  if (bad) play("error");
  set({ toast: { text, bad, n: mine } });
  setTimeout(() => store.toast?.n === mine && set({ toast: null }), ms);
}

/** Runs something that may fail and shows the message if it does. Returns undefined after an error. */
export async function attempt<T>(job: Promise<T>): Promise<T | undefined> {
  try { return await job; } catch (e) { toast(String(e), true); return undefined; }
}

async function reload() {
  const data = await attempt(api.state());
  if (!data) return;
  // Something finished installing or updating? Let you know, you may be looking elsewhere.
  const before = store.data?.boxes;
  if (before && data.boxes.some((b) => b.installed && !b.busy && before.some((o) => o.id === b.id && o.busy && o.installed?.sha256 !== b.installed!.sha256))) play("done");
  // Later on, the "syncing" event is always newer than this.
  set(before ? { data } : { data, syncing: data.syncing });
}

export function connect() {
  const off = [
    listen("changed", reload),
    listen<Progress & { id: string }>("progress", ({ payload: { id, ...p } }) => set((s) => ({ progress: { ...s.progress, [id]: follow(s.progress[id], p, Date.now()) } }))),
    listen<{ id: string; line: string }>("log", ({ payload: { id, line } }) =>
      set((s) => ({ logs: { ...s.logs, [id]: [...(s.logs[id] ?? []).slice(-299), line] } }))),
    listen<SyncStep>("syncing", ({ payload }) => set({ syncing: payload })),
    listen<string>("problem", ({ payload }) => toast(payload, true)),
    listen<Offer>("offer", ({ payload }) => set({ offer: payload })),
    listen<{ id: string; name: string; failed: boolean; canRollback: boolean }>("ended", ({ payload: p }) => {
      if (p.failed && p.canRollback) set({ failed: p });
      else if (p.failed) toast(`${p.name} closed with an error right after starting. The log in its box may say why.`, true);
    }),
  ];
  reload();
  return () => off.forEach((p) => p.then((f) => f()));
}
