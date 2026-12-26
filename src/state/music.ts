// What the music player shows. Not in the big store: the time changes twice a second, and then everything would draw again.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";

export type Playing = { box: string; item: string; album: string; title: string; by: string; n: number; of: number; paused: boolean; at: number; length: number };

let now: Playing | null = null;
const watchers = new Set<() => void>();
export function setMusic(m: Playing | null) { now = m; document.body.classList.toggle("music", !!m); watchers.forEach((w) => w()); }
const watch = (w: () => void) => (watchers.add(w), () => void watchers.delete(w));
export const useMusic = () => useSyncExternalStore(watch, () => now);
/** Only changes when another song starts, or when it pauses or stops. "" = nothing from this box. */
export const useSongOf = (box: string) => useSyncExternalStore(watch, () => (now?.box === box ? JSON.stringify({ item: now.item, n: now.n, paused: now.paused }) : ""));

export function connectMusic() {
  const off = listen<Playing | null>("music", ({ payload }) => setMusic(payload));
  return () => void off.then((f) => f());
}
