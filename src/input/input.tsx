// One input system for keyboard, mouse and controller. All of them end up as the same few actions.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api";
import { play, soundOf } from "../sound";
import { pickNext, type Dir } from "./nav";

export type Action = "back" | "menu" | "filter" | "filterBack" | "sort" | "art" | "options" | "search";
export type Mode = "keyboard" | "xbox" | "playstation";
type Handler = (a: Action) => void;

/** Open windows, the top one last. Only the top one gets input. */
const layers: { el: HTMLElement; on: Handler }[] = [];
const top = () => layers[layers.length - 1];
const isField = (e: Element | null): e is HTMLInputElement | HTMLTextAreaElement => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement;

function targets() {
  const root = top()?.el;
  // The music player is always there, also next to an open window. It comes last, so a window still starts at its own buttons.
  return root ? [...root.querySelectorAll<HTMLElement>("[data-f]"), ...document.querySelectorAll<HTMLElement>("[data-everywhere] [data-f]")].filter((e) => e.offsetParent !== null) : [];
}
function focusFirst() {
  const t = targets();
  (t.find((e) => e.hasAttribute("data-first")) ?? t[0])?.focus();
}
function show(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function move(dir: Dir) {
  const all = targets(), now = document.activeElement as HTMLElement | null;
  if (!now || !all.includes(now)) return focusFirst();
  // A focused text block (like a script to review) scrolls first, and lets go at its end.
  if (now instanceof HTMLPreElement && (dir === "down" ? now.scrollTop + now.clientHeight < now.scrollHeight - 1 : dir === "up" && now.scrollTop > 0)) {
    return now.scrollBy({ top: dir === "down" ? 80 : -80 });
  }
  // A tab with only text below it: up and down read that text. Up leaves once you're back at the top.
  const page = now.hasAttribute("data-read") && now.closest<HTMLElement>(".scroll");
  if (page && (dir === "down" || (dir === "up" && now.getBoundingClientRect().top < page.getBoundingClientRect().top))) {
    return page.scrollBy({ top: dir === "down" ? 120 : -120 });
  }
  // A heading that you opened, with text below it: read that first, and then go to the next heading.
  const reading = now.hasAttribute("data-read-part") ? now.closest<HTMLElement>("section") : null, view = reading?.closest<HTMLElement>(".scroll");
  if (reading && view) {
    const [a, b] = [reading.getBoundingClientRect(), view.getBoundingClientRect()], below = a.bottom - b.bottom, above = b.top - a.top;
    if (dir === "down" ? below > 1 : dir === "up" && above > 1) return view.scrollBy({ top: dir === "down" ? Math.min(120, below) : -Math.min(120, above) });
  }
  let others = all.filter((e) => e !== now);
  const pick = () => pickNext(now.getBoundingClientRect(), others.map((e) => e.getBoundingClientRect()), dir);
  // First stay in the part that scrolls. Something that scrolled out of view there comes before the bar above it.
  const part = now.parentElement?.closest(".scroll"), everything = others;
  if (part && (dir === "up" || dir === "down")) others = others.filter((e) => part.contains(e));
  let i = pick();
  // In a very long list the next line can still be loading. Then wait for it, and don't jump out of the list.
  const line = now.closest<HTMLElement>("[data-line]"), long = line?.closest<HTMLElement>("[data-long]");
  if (line && long && (dir === "up" || dir === "down") && !(i >= 0 && long.contains(others[i])) && Number(line.dataset.line) !== (dir === "up" ? 0 : Number(long.dataset.long) - 1)) return;
  if (i < 0) { others = everything; i = pick(); }
  if (i >= 0) { show(others[i]); play("move"); }
  // Nothing to go to? Then there may still be text to read above or below.
  else if (dir === "up" || dir === "down") {
    const text = [...(top()?.el.querySelectorAll<HTMLElement>(".scroll") ?? [])].find((e) => e.scrollHeight > e.clientHeight + 1);
    text?.scrollBy({ top: dir === "down" ? 120 : -120 });
  }
}
/** Opens the keyboard on the screen of a Steam Deck. On other computers the backend does nothing. */
function type(e: Element | null) {
  if (!isField(e)) return;
  const r = e.getBoundingClientRect(), px = (n: number) => Math.round(n * devicePixelRatio);
  void api.screenKeyboard([px(r.left), px(r.top), px(r.width), px(r.height)], e instanceof HTMLTextAreaElement, document.body.classList.contains("pad")).catch(() => {});
}
const ACTION_SOUND = { back: "back", menu: "select", filter: "tab", filterBack: "tab", sort: "tab", art: "select", options: "select", search: "select" } as const;
const send = (a: Action) => { play(ACTION_SOUND[a]); top()?.on(a); };

const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const KEYS: Record<string, Action> = { Escape: "back", F1: "menu", F2: "filter", F3: "sort", F4: "art", F6: "options", F7: "search" };
const PAD: Record<string, Action> = { b: "back", start: "menu", rb: "filter", lb: "filterBack", select: "sort", rt: "art", x: "options", y: "search" };

/** Starts listening. Returns which kind of buttons the prompt bar should show. */
export function useInput(): Mode {
  const [mode, setMode] = useState<Mode>("keyboard");
  useEffect(() => {
    const toKeyboard = () => { setMode("keyboard"); document.body.classList.remove("pad"); };
    const key = (e: KeyboardEvent) => {
      toKeyboard();
      const el = document.activeElement;
      const dir = ARROWS[e.key];
      if (dir) {
        // Inside a text box, left and right move the text cursor. In a big one, so do up and down.
        if (isField(el) && (dir === "left" || dir === "right" || el instanceof HTMLTextAreaElement)) return;
        e.preventDefault();
        move(dir);
      } else if (KEYS[e.key]) {
        e.preventDefault();
        if (!e.repeat) send(e.key === "F2" && e.shiftKey ? "filterBack" : KEYS[e.key]);
      } else if (e.key === "Tab") {
        // Keep Tab inside the open window.
        const t = targets(), i = t.indexOf(el as HTMLElement);
        e.preventDefault();
        if (t.length) { show(t[(i + (e.shiftKey ? -1 : 1) + t.length) % t.length]); play("move"); }
      } else if ((e.ctrlKey || e.metaKey) && e.key === "f") { e.preventDefault(); send("search"); }
    };
    // Moving the mouse over something focuses it, so mouse and controller never disagree.
    const hover = (e: MouseEvent) => {
      if (!e.movementX && !e.movementY) return; // the page scrolled under a mouse that didn't move
      toKeyboard();
      if (isField(document.activeElement)) return;
      const el = (e.target as Element).closest?.<HTMLElement>("[data-f]");
      if (el && el !== document.activeElement && (top()?.el.contains(el) || el.closest("[data-everywhere]"))) { el.focus({ preventScroll: true }); play("move"); }
    };
    // Mouse, Enter and the A button all end up as a click, so one place is enough for their sound.
    const click = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.("[data-f]"), sound = el && soundOf(el);
      if (sound) play(sound);
      // Only when you choose a text box. Moving past one with the arrows or stick doesn't open it.
      type(e.target as Element);
    };
    const menu = (e: MouseEvent) => {
      if (isField(e.target as Element)) return;
      e.preventDefault();
      if ((e.target as Element).closest("[data-box]")) send("options");
    };
    // If the focused button disappears (say, "Add" after adding), move on instead of losing your place.
    let last: Element | null = null, spot = { x: 0, y: 0 };
    const remember = (e: FocusEvent) => {
      last = e.target as Element;
      const r = last.getBoundingClientRect();
      spot = { x: r.left, y: r.top };
    };
    const closest = () => {
      const far = (e: Element) => { const r = e.getBoundingClientRect(); return Math.hypot(r.left - spot.x, r.top - spot.y); };
      const t = targets();
      if (t.length) show(t.reduce((a, b) => (far(b) < far(a) ? b : a)));
    };
    const watch = new MutationObserver(() => { if (last && !last.isConnected) { last = null; if (document.activeElement === document.body) closest(); } });
    watch.observe(document.body, { childList: true, subtree: true });
    addEventListener("focusin", remember);
    addEventListener("keydown", key);
    addEventListener("mousemove", hover);
    addEventListener("click", click, true);
    addEventListener("contextmenu", menu);
    const pad = listen<{ button: string; style: Mode }>("pad", ({ payload: { button, style } }) => {
      setMode(style);
      document.body.classList.add("pad");
      if (button === "a") {
        const el = document.activeElement as HTMLElement | null;
        if (el && targets().includes(el)) el.click(); else focusFirst();
      } else if (PAD[button]) { send(PAD[button]); if (button === "y") type(document.activeElement); }
      else move(button as Dir);
    });
    return () => {
      watch.disconnect();
      removeEventListener("focusin", remember);
      removeEventListener("keydown", key); removeEventListener("mousemove", hover); removeEventListener("click", click, true); removeEventListener("contextmenu", menu);
      pad.then((off) => off());
    };
  }, []);
  return mode;
}

/** A window that takes over input while it's open, and gives focus back when it closes. */
export function Layer({ on, className, children, label }: { on: Handler; className?: string; children: ReactNode; label?: string }) {
  const ref = useRef<HTMLDivElement>(null), handler = useRef(on);
  handler.current = on;
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const me = { el: ref.current!, on: (a: Action) => handler.current(a) };
    layers.push(me);
    focusFirst();
    return () => {
      layers.splice(layers.indexOf(me), 1);
      if (before?.isConnected) before.focus({ preventScroll: true }); else focusFirst();
    };
  }, []);
  return <div ref={ref} className={className} role={label ? "dialog" : undefined} aria-label={label} aria-modal={label ? true : undefined}>{children}</div>;
}
