// A pretend OpenClient for the Firefox module. node mock.mjs <data folder> <index.js> <commands as JSON> -> prints what the module asked
import { renameSync, readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
const [data, file, cmds] = process.argv.slice(2);
const L = {}, out = { pins: {}, launches: [], ui: null, calls: [] };
const P = (p) => join(data, p), W = (p, d) => { mkdirSync(dirname(P(p)), { recursive: true }); writeFileSync(P(p), d); };
const PINS = join(data, "pins.json"); if (existsSync(PINS)) out.pins = JSON.parse(readFileSync(PINS, "utf8"));
const H = {
  "system.info": () => ({ os: "x", installed: true, running: false }), "ui.install": () => 1,
  "fs.readText": ({ path }) => readFileSync(P(path), "utf8"), "fs.writeText": ({ path, text }) => W(path, text),
  "fs.rename": ({ from, to }) => renameSync(P(from), P(to)),
  "fs.list": ({ path }) => (existsSync(P(path)) ? readdirSync(P(path), { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })) : null),
  "fs.pack": ({ path, files }) => { const t = P("packtmp"); rmSync(t, { recursive: true, force: true }); for (const f of files) W("packtmp/" + f.name, f.text); mkdirSync(dirname(P(path)), { recursive: true }); rmSync(P(path), { force: true }); execFileSync(process.env.PY || "python3", ["-c", "import shutil,sys;shutil.make_archive(sys.argv[1],'zip',sys.argv[2]);import os;os.replace(sys.argv[1]+'.zip',sys.argv[1])", P(path), t]); rmSync(t, { recursive: true }); },
  "library.pin": (p) => { out.pins[p.id] = p; }, "library.unpin": ({ id }) => { delete out.pins[id]; }, "library.pins": ({ ids }) => ids.filter((i) => out.pins[i]),
  "process.launch": (p) => { out.launches.push(p); },
};
const openclient = { call: async (m, p = {}) => { out.calls.push(m); if (m === "fs.writeText" || m === "fs.pack") (out.raw ??= []).push({ method: m, params: p }); if (!H[m]) throw new Error("unknown " + m); return JSON.parse(JSON.stringify(H[m](p) ?? null)); }, render: (u) => { out.ui = u; }, on: (e, f) => { L[e] = f; } };
const ctx = vm.createContext({ openclient, URL, URLSearchParams, console, setTimeout, TextEncoder });
vm.runInContext(readFileSync(file, "utf8"), ctx);
const wait = () => new Promise((r) => setTimeout(r, 900));
await wait();
for (const c of JSON.parse(cmds)) { if (c === "refresh") await L.refresh(); else await L.action(c); await wait(); out.texts = [...new Set([...(out.texts ?? []), ...out.ui.tabs[1].blocks.filter((b) => b.type === "text").map((b) => b.text)])]; }
mkdirSync(data, { recursive: true }); writeFileSync(PINS, JSON.stringify(out.pins)); console.log(JSON.stringify(out));
