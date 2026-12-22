// Makes OpenClient's menu sounds from nothing but maths. Run it with:  npm run sounds
// Want your own? Replace the .wav files in src-tauri/sounds (keep the names) and build again.
//
// A sound is a list of 44,100 numbers per second. A sine wave gives a soft tone, and an "envelope"
// makes it start quickly and fade out, like a plucked string.
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RATE = 44100;

/** One note. from/to: pitch in Hz, at: start in seconds, len: length, vol: loudness, soft: how gently it starts, bell: extra shimmer */
const note = (from, len, { to = from, at = 0, vol = 0.3, soft = 0.004, bell = 0, wave = Math.sin } = {}) => ({ from, to, at, len, vol, soft, bell, wave });

export function render(notes) {
  const out = new Float64Array(Math.ceil(Math.max(...notes.map((n) => n.at + n.len)) * RATE));
  for (const n of notes) {
    let phase = 0;
    for (let i = 0; i < n.len * RATE; i++) {
      const t = i / RATE, x = t / n.len;
      phase += (2 * Math.PI * n.from * (n.to / n.from) ** x) / RATE; // slide smoothly from one pitch to the other
      const envelope = Math.min(1, t / n.soft) * Math.exp(-5 * x) * Math.min(1, (1 - x) * 12);
      out[Math.floor(n.at * RATE) + i] += n.vol * envelope * (n.wave(phase) + n.bell * Math.sin(phase * 2.76) * Math.exp(-9 * x));
    }
  }
  return out;
}

/** Wraps the numbers in a .wav file: a 44-byte header, then the samples as 16-bit numbers. */
export function wav(samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return b;
}

const SOUNDS = {
  move: [note(520, 0.055, { to: 470, vol: 0.13 })],
  select: [note(523, 0.09, { vol: 0.2 }), note(784, 0.16, { at: 0.045, vol: 0.22, bell: 0.15 })],
  back: [note(587, 0.08, { vol: 0.18 }), note(392, 0.15, { at: 0.045, vol: 0.2 })],
  tab: [note(660, 0.08, { to: 740, vol: 0.15, bell: 0.2 })],
  toggle: [note(880, 0.05, { vol: 0.14 }), note(1175, 0.09, { at: 0.035, vol: 0.14 })],
  launch: [note(130.8, 0.9, { vol: 0.24, soft: 0.03 }), note(261.6, 0.7, { vol: 0.16, soft: 0.02 }), note(392, 0.7, { at: 0.09, vol: 0.16, bell: 0.2 }), note(523.3, 0.75, { at: 0.18, vol: 0.16, bell: 0.25 }), note(784, 0.9, { at: 0.27, vol: 0.15, bell: 0.3 })],
  done: [note(659, 0.22, { vol: 0.2, bell: 0.3 }), note(988, 0.5, { at: 0.11, vol: 0.2, bell: 0.35 })],
  error: [note(220, 0.16, { to: 200, vol: 0.28 }), note(165, 0.28, { at: 0.12, to: 147, vol: 0.3 })],
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = new URL("../src-tauri/sounds/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const [name, notes] of Object.entries(SOUNDS)) writeFileSync(new URL(`${name}.wav`, dir), wav(render(notes)));
  console.log("Made:", Object.keys(SOUNDS).join(", "));
}
