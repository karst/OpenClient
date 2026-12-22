// Asks Rust to play a menu sound. Settings such as the volume are handled there.
import { api } from "./api";

export type Sound = "move" | "select" | "back" | "tab" | "toggle" | "launch" | "done" | "error";
let last = 0;

export function play(name: Sound) {
  // Holding a direction moves fast. More than one tick per 45 ms becomes noise.
  if (name === "move") { const t = performance.now(); if (t - last < 45) return; last = t; }
  api.playSound(name).catch(() => {});
}

/** Which sound belongs to pressing this? */
export function soundOf(el: Element): Sound | null {
  if (el.getAttribute("aria-disabled") || el.matches("input, textarea, pre")) return null;
  if (el.getAttribute("role") === "switch") return "toggle";
  if (el.getAttribute("role") === "tab" || el.closest("nav")) return "tab";
  return "select";
}
