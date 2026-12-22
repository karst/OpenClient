// Makes the 8-bit sounds in this folder:  node retro-sounds/make.mjs
// A square wave (only high or low, nothing in between) is what old game consoles sounded like.
import { writeFileSync } from "node:fs";
const RATE = 22050;
/** [pitch in Hz, seconds] one after the other */
const tune = (notes, vol = 0.1) => notes.flatMap(([hz, len]) => Array.from({ length: Math.round(len * RATE) }, (_, i) => {
  const t = i / RATE, fade = Math.min(1, (len - t) * 60);
  return hz ? vol * fade * (Math.sin(2 * Math.PI * hz * t) >= 0 ? 1 : -1) : 0;
}));
function wav(s) {
  const b = Buffer.alloc(44 + s.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + s.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(s.length * 2, 40);
  s.forEach((x, i) => b.writeInt16LE(Math.round(x * 32767), 44 + i * 2));
  return b;
}
const SOUNDS = {
  move: [[440, 0.025]], select: [[523, 0.04], [1047, 0.07]], back: [[523, 0.04], [262, 0.07]], tab: [[659, 0.03], [784, 0.03]],
  toggle: [[988, 0.03], [1319, 0.05]], launch: [[262, 0.08], [330, 0.08], [392, 0.08], [523, 0.08], [659, 0.08], [1047, 0.2]],
  done: [[988, 0.07], [1319, 0.25]], error: [[196, 0.1], [147, 0.18]],
};
for (const [name, notes] of Object.entries(SOUNDS)) writeFileSync(new URL(`${name}.wav`, import.meta.url), wav(tune(notes)));
