// Your GameCube and Wii games in OpenClient, played with Dolphin.
//
// This module contains no code from Dolphin. It reads the first bytes of your games to know which game it is, reads and
// writes the settings files that Dolphin documents, and starts Dolphin with its normal options (--exec, --user).
// It never downloads games and doesn't link to them: you bring your own.
//
//   roms   the folder with your games, which you choose
//   user   Dolphin's own folder: saves, settings, screenshots
//   sys    comes with Dolphin on Windows: names and cheat codes of many games. Elsewhere we read the same
//          files from Dolphin's page on GitHub.

const call = openclient.call;
const SYS_WEB = "https://raw.githubusercontent.com/dolphin-emu/dolphin/master/Data/Sys";
const TYPES = /\.(iso|gcm|rvz|wia|gcz|ciso|wbfs|wad|tgc)$/i;

/** Everything the screen depends on. Change it, then call draw(). */
const s = {
  busy: "", error: "", note: "", info: {}, view: "home", query: "",
  folder: null, games: [], hidden: 0, pinned: [], names: null,
  cur: null, // the game you're looking at
};

// ------------------------------------------------------------------ helpers

async function work(text, job) {
  if (s.busy) return;
  s.busy = text || "One moment..."; s.error = ""; s.note = "";
  draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const list = async (root, path) => (await call("fs.list", { root, path }).catch(() => null)) ?? [];
const read = (root, path) => call("fs.readText", { root, path }).catch(() => "");
const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.ceil(n / 1e3)} kB`);
const date = (sec) => new Date(sec * 1000).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const bytes = async (root, path, offset, length) => Uint8Array.from(atob(await call("fs.readBytes", { root, path, offset, length })), (c) => c.charCodeAt(0));
const u32 = (b, at, little) => new DataView(b.buffer, b.byteOffset).getUint32(at, little);
const ascii = (b, from, to) => { let t = ""; for (let i = from; i < to && b[i]; i++) t += String.fromCharCode(b[i]); return t.trim(); };
const count = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const T = (text) => ({ type: "text", text });
const B = (id, label, more = {}) => ({ type: "button", id, label, ...more });

// ------------------------------------------------------------------ which game is this?

/** Every disc starts with a 6-letter id and its name. Compressed files keep that part somewhere else. */
async function header(path) {
  const b = await bytes("roms", path, 0, 0x480);
  if (b.length < 0x80) return null;
  const magic = ascii(b, 0, 4);
  if (magic.startsWith("RVZ") || magic.startsWith("WIA")) return b.subarray(0x58, 0xd8);
  if (magic === "WBFS") return bytes("roms", path, 2 ** b[8], 0x80);
  if (magic === "CISO") return b.length ? bytes("roms", path, 0x8000, 0x80) : null;
  if (u32(b, 0, true) === 0xb10bc001) { // GCZ: a list of blocks, each one zipped
    const blocks = u32(b, 28, true), start = 32 + blocks * 12, packed = !(b[39] & 0x80);
    const first = await bytes("roms", path, start + u32(b, 32, true), u32(b, 24, true) + 1024);
    return packed ? unzip(first) : first;
  }
  if (u32(b, 0) === 0xae0f38a2) return bytes("roms", path, u32(b, 8), 0x80); // TGC
  return b;
}
/** Unzips just the beginning. There may be more data behind it, so an error at the end is fine. */
async function unzip(data) {
  const r = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const out = [];
  try { while (out.length < 0x80) { const { value, done } = await r.read(); if (done) break; out.push(...value.subarray(0, 0x80)); } } catch {}
  return Uint8Array.from(out);
}

const REGIONS = { E: "USA", J: "Japan", K: "Korea", W: "Taiwan" };
async function identify(path) {
  if (/\.wad$/i.test(path)) { // installed Wii software: the id is at the end of the number in its ticket
    const b = await bytes("roms", path, 0, 0x20), up = (n) => Math.ceil(n / 64) * 64;
    if (b.length < 0x20 || u32(b, 0) !== 0x20) return null;
    const t = await bytes("roms", path, up(0x20) + up(u32(b, 8)) + 0x1dc, 8), id = ascii(t, 4, 8);
    return /^[A-Z0-9]{4}$/.test(id) ? { id, four: id, kind: "Wii", title: "", disc: 0 } : null;
  }
  const h = await header(path);
  if (!h || h.length < 0x60) return null;
  const wii = u32(h, 0x18) === 0x5d1c9ea3, cube = u32(h, 0x1c) === 0xc2339f3d, id = ascii(h, 0, 6);
  if (!(wii || cube) || !/^[A-Z0-9]{6}$/.test(id)) return null;
  return { id, four: id.slice(0, 4), kind: wii ? "Wii" : "GameCube", title: ascii(h, 0x20, 0x60), disc: h[6] };
}

const known = new Map(); // path and size -> what it is, so every file is read only once
async function gameNames() {
  if (s.names) return s.names;
  const text = (await read("sys", "wiitdb-en.txt")) || (await call("net.fetch", { url: `${SYS_WEB}/wiitdb-en.txt` }).catch(() => ""));
  if (!text) return new Map();
  return (s.names = new Map(text.split(/\r?\n/).map((l) => l.split(" = ")).filter((p) => p.length > 1).map(([id, ...n]) => [id.trim(), n.join(" = ").trim()])));
}
const fromFile = (path) => path.split("/").pop().replace(TYPES, "").replace(/\s*[[(].*$/, "").trim() || path;

async function loadHome() {
  s.info = await call("system.info");
  const g = await call("games.list");
  s.folder = g.folder;
  s.hidden = 0;
  const found = g.games.filter((x) => TYPES.test(x.path)), names = found.length ? await gameNames() : new Map(), out = [];
  for (const x of found) {
    const key = `${x.path}|${x.size}`;
    if (x.here && !known.has(key)) known.set(key, await identify(x.path).catch(() => null));
    const k = known.get(key);
    // An .iso can be anything, like a Linux disc. Don't show those.
    if (x.here && !k) { s.hidden++; continue; }
    out.push({ ...x, ...(k ?? { id: "", four: "", kind: "", disc: 0 }), region: k ? REGIONS[k.four[3]] ?? "Europe" : "",
      name: (names.get(k?.id) || k?.title || fromFile(x.path)) + (k?.disc ? ` (disc ${k.disc + 1})` : "") });
  }
  s.games = out.sort((a, b) => a.name.localeCompare(b.name));
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.path) });
}

// ------------------------------------------------------------------ Dolphin's settings files

/** Keeps every line, also the ones we don't understand. The first section has no name. */
function parse(text) {
  const out = [{ name: "", lines: [] }];
  for (const l of text.split(/\r?\n/)) { const m = l.match(/^\s*\[([^\]]+)\]\s*$/); if (m) out.push({ name: m[1], lines: [] }); else out.at(-1).lines.push(l); }
  return out;
}
const lines = (ini, name) => ini.filter((x) => x.name === name).flatMap((x) => x.lines);
const keyOf = (l) => l.match(/^\s*([^=#;$+*\s][^=]*?)\s*=/)?.[1];
const get = (ini, name, key) => lines(ini, name).findLast((l) => keyOf(l) === key)?.replace(/^[^=]*=\s*/, "").trim() ?? "";
function put(ini, name, change) {
  let x = ini.find((y) => y.name === name);
  if (!x) ini.push((x = { name, lines: [] }));
  x.lines = change(x.lines);
}
const set = (ini, name, key, value) => put(ini, name, (l) => { const rest = l.filter((y) => keyOf(y) !== key); while (rest.length && !rest.at(-1).trim()) rest.pop(); return value === "" ? rest : [...rest, `${key} = ${value}`]; });
const write = (ini) => ini.filter((x) => x.name || x.lines.some((l) => l.trim())).map((x) => {
  const l = [...x.lines]; while (l.length && !l.at(-1).trim()) l.pop();
  return !l.length && x.name ? "" : [...(x.name ? [`[${x.name}]`] : []), ...l].join("\n") + "\n";
}).filter(Boolean).join("\n");

const iniPath = (c) => `GameSettings/${c.id}.ini`;
/** Dolphin writes these files itself while it's open, so we only touch them when it's closed. */
function closed() { if (s.info.running) throw new Error("Close Dolphin first. It would undo this change."); }
async function change(c, edit) {
  closed();
  const ini = parse(await read("user", iniPath(c)));
  edit(ini);
  await call("fs.writeText", { root: "user", path: iniPath(c), text: write(ini) });
  c.ini = ini;
}

/** Dolphin's own window then shows your games too. Also keeps it from updating itself: OpenClient does that. */
async function tellDolphin() {
  if (s.info.running || !s.folder) return;
  const ini = parse(await read("user", "Config/Dolphin.ini"));
  if (Number(get(ini, "General", "ISOPaths"))) return;
  set(ini, "General", "ISOPaths", "1");
  set(ini, "General", "ISOPath0", s.folder);
  set(ini, "General", "RecursiveISOPaths", "True");
  await call("fs.writeText", { root: "user", path: "Config/Dolphin.ini", text: write(ini) });
}

// What you can choose per game. "" = whatever is set in Dolphin itself.
const D = { "": "As in Dolphin" }, YESNO = { ...D, True: "On", False: "Off" };
const OPTIONS = [
  ["Video_Settings", "InternalResolution", "Resolution", { ...D, 1: "Original", 2: "2x, for 720p", 3: "3x, for 1080p", 4: "4x, for 1440p", 6: "6x, for 4K", 8: "8x, for 5K" }],
  ["Video_Settings", "AspectRatio", "Picture shape", { ...D, 0: "Automatic", 1: "Wide (16:9)", 2: "Classic (4:3)", 3: "Stretch to the window" }],
  ["Video_Settings", "wideScreenHack", "Make a 4:3 game wide (can show glitches)", YESNO],
  ["Video_Settings", "MSAA", "Smooth edges", { ...D, 1: "Off", 2: "2x", 4: "4x", 8: "8x" }],
  ["Video_Settings", "ShaderCompilationMode", "Less stutter", { ...D, 0: "Off", 2: "On (needs a good graphics card)", 3: "On, may miss objects for a moment" }],
  ["Video_Hardware", "VSync", "VSync, against torn pictures", YESNO],
  ["Display", "Fullscreen", "Full screen", YESNO],
  ["Core", "CPUThread", "Two processor cores (faster, sometimes less stable)", YESNO],
];

// ------------------------------------------------------------------ one game

const dir4 = (four) => [...four].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");

async function loadSaves(c) {
  const out = [];
  // GameCube: a folder per memory card, with a file per save. The first letters inside say which game it's for.
  for (const region of c.kind === "GameCube" ? await list("user", "GC") : []) for (const card of region.dir ? await list("user", `GC/${region.name}`) : []) {
    if (!card.dir) continue;
    for (const f of await list("user", `GC/${region.name}/${card.name}`)) {
      if (!/\.gci$/i.test(f.name)) continue;
      const path = `GC/${region.name}/${card.name}/${f.name}`;
      if (ascii(await bytes("user", path, 0, 4), 0, 4) === c.four) out.push({ path, title: f.name.replace(/\.gci$/i, "").replace(/^..-....-/, ""), about: `${card.name} · ${size(f.size)} · ${date(f.time)}` });
    }
  }
  if (c.kind === "Wii") for (const group of ["00010000", "00010001", "00010004"]) {
    const path = `Wii/title/${group}/${dir4(c.four)}/data`, files = (await list("user", path)).filter((f) => f.name !== "nocopy" || !f.dir);
    if (files.length) out.push({ path, title: "Wii save", about: `${count(files.length, "file")} · ${date(Math.max(...files.map((f) => f.time)))}` });
  }
  return out;
}

async function loadGame(path, part) {
  const g = s.games.find((x) => x.path === path);
  if (!g) { s.cur = null; if (s.view === "game") s.view = "home"; throw new Error("That game is gone."); }
  const c = (s.cur = { cheats: null, ...(s.cur?.path === path ? s.cur : {}), ...g });
  if (!c.id) return; // only in the backup, so there's nothing to look at yet
  const need = (p) => !part || part === p;
  if (need("ini")) c.ini = parse(await read("user", iniPath(c)));
  if (need("saves")) {
    c.saves = await loadSaves(c);
    c.states = (await list("user", "StateSaves")).filter((f) => new RegExp(`^${c.id}\\.s\\d+$`).test(f.name)).map((f) => ({ path: `StateSaves/${f.name}`, title: `Slot ${Number(f.name.split(".s").pop())}`, about: `${size(f.size)} · ${date(f.time)}` }));
  }
  if (need("shots")) c.shots = (await list("user", `ScreenShots/${c.id}`)).filter((f) => /\.(png|jpe?g)$/i.test(f.name)).sort((a, b) => b.time - a.time);
  if (need("textures")) c.textures = (await list("user", `Load/Textures/${c.id}`)).filter((f) => f.name !== README);
  if (need("notes")) c.notes = await read("user", `OpenClient/notes/${c.id}.txt`);
  if (need("cheats") && c.cheats) await loadCheats(c);
}
const README = "Put textures here.txt";

/** Codes that come with Dolphin, plus your own. Each one starts with $ and its name. */
async function loadCheats(c) {
  const builtin = [];
  for (const id of c.id.length === 6 ? [c.id.slice(0, 3), c.id] : [c.id]) {
    // On Windows the files are here. A game without such a file is normal.
    const own = await read("sys", `GameSettings/${id}.ini`);
    builtin.push(...parse(own || (s.info.os === "windows" ? "" : await call("net.fetch", { url: `${SYS_WEB}/GameSettings/${id}.ini` }).catch(() => ""))));
  }
  c.cheats = [];
  for (const kind of ["ActionReplay", "Gecko"]) {
    const on = new Set(lines(c.ini, `${kind}_Enabled`).map((l) => l.trim())), off = new Set(lines(c.ini, `${kind}_Disabled`).map((l) => l.trim()));
    for (const [ini, mine] of [[builtin, false], [c.ini, true]]) for (const l of lines(ini, kind)) {
      const m = l.match(/^([$+])\s*\$?(.*)$/);
      if (!m) continue;
      const name = (kind === "Gecko" ? m[2].split("[")[0] : m[2]).trim();
      if (name && !c.cheats.some((x) => x.kind === kind && x.name === name)) c.cheats.push({ kind, name, mine, on: on.has(`$${name}`) || (m[1] === "+" && !off.has(`$${name}`)) });
    }
  }
}
const switchCheat = (c, x, on) => change(c, (ini) => {
  const line = `$${x.name}`, without = (l) => l.filter((y) => y.trim() !== line && y.trim());
  put(ini, `${x.kind}_Enabled`, (l) => (on ? [...without(l), line] : without(l)));
  put(ini, `${x.kind}_Disabled`, (l) => (on ? without(l) : [...without(l), line]));
  if (on) set(ini, "Core", "EnableCheats", "True"); // without this, Dolphin ignores all codes
});
/** What you paste: a name on the first line, and the code below it. */
async function addCheat(c, kind, text) {
  const [first, ...rest] = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), name = (first ?? "").replace(/^\$/, "").replace(/[[\]]/g, "").trim();
  const code = rest.filter((l) => !l.startsWith("*"));
  const ok = kind === "Gecko" ? /^[0-9A-F]{8} [0-9A-F]{8}$/i : /^([0-9A-F]{8} [0-9A-F]{8}|[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{5})$/i;
  if (!name || !code.length) throw new Error("Put the name on the first line, and the code on the lines below it.");
  const bad = code.find((l) => !ok.test(l));
  if (bad) throw new Error(`This line doesn't look like ${kind === "Gecko" ? "a Gecko" : "an Action Replay"} code: ${bad.slice(0, 60)}`);
  if (c.cheats.some((x) => x.kind === kind && x.name === name)) throw new Error("There already is a code with that name.");
  await change(c, (ini) => put(ini, kind, (l) => [...l.filter((y) => y.trim()), `$${name}`, ...code]));
  await switchCheat(c, { kind, name }, true);
  await loadCheats(c);
  c.adding = false; c.draft = {};
  s.note = `${name} is added and switched on.`;
}
const removeCheat = (c, x) => change(c, (ini) => {
  let skip = false;
  put(ini, x.kind, (l) => l.filter((y) => { if (/^[$+]/.test(y)) skip = y.replace(/^[$+]\s*\$?/, "").split("[")[0].trim() === x.name; return !skip; }));
  for (const end of ["_Enabled", "_Disabled"]) put(ini, x.kind + end, (l) => l.filter((y) => y.trim() !== `$${x.name}`));
});

// -b closes Dolphin when you stop the game, so you're back here right away.
const startArgs = (path, state) => ["-b", "-e", `{roms}/${path}`, ...(state ? ["-s", `{user}/${state}`] : [])];
async function start(path, state) {
  if (!s.info.installed) return installApp();
  if (s.info.running) throw new Error("Dolphin is already open. Close it first.");
  await tellDolphin().catch(() => {});
  await call("process.launch", { args: startArgs(path, state) });
}
async function togglePin(g) {
  if (s.pinned.includes(g.path)) await call("library.unpin", { id: g.path });
  else await call("library.pin", { id: g.path, title: g.name, subtitle: `${g.kind}, in Dolphin`, artwork: g.name.replace(/ \(disc \d+\)$/, ""), args: startArgs(g.path) });
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.path) });
}
/** OpenClient shows a warning the first time, and nothing happens until you agree. */
async function backup(g, on) {
  await call(on ? "games.save" : "games.forget", { path: g.path });
  await loadHome();
}

// ------------------------------------------------------------------ screen

/** OpenClient asks for your OK and shows where it comes from. Older versions don't have this yet. */
const installApp = () => call("ui.install").catch(() => { throw new Error("Press Install at the top of Dolphin's own page."); });
const setup = () => (s.info.installed ? [] : s.info.installing ? [T("Installing Dolphin...")] : [B("install", "Install Dolphin", { main: true })]);
const LAST = (g) => `${g.name} isn't on this computer. If you don't have it anywhere else, this deletes your last copy. That can't be undone.`;
const status = () => [...(s.busy ? [T(s.busy)] : []), ...(s.error ? [T(`⚠ ${s.error}`)] : []), ...(s.note ? [T(s.note)] : [])];
const about = (g) => [g.kind, g.region, size(g.size), g.busy ? "copying..." : g.saved ? "in your backup" : "", g.here ? "" : "not on this computer"].filter(Boolean).join(" · ");
const canPin = (g) => (s.pinned.includes(g.path) ? "Remove from main page" : "Add to main page");

function homeTabs() {
  if (s.view === "game" && s.cur) return gameTabs(s.cur, true);
  if (!s.folder) return [{ id: "games", title: "Games", blocks: [
    T("Choose the folder with your GameCube and Wii games. OpenClient only reads it: nothing is moved or changed."),
    B("folder", "Choose folder", { main: true }), ...setup(), ...status(),
    T("OpenClient doesn't come with games and can't download them. Use copies of discs that you own. Dolphin's website explains how to make them."),
  ] }];
  const q = s.query.toLowerCase(), shown = s.games.filter((g) => g.name.toLowerCase().includes(q) || g.path.toLowerCase().includes(q)), saved = s.games.filter((g) => g.saved);
  return [{ id: "games", title: "Games", blocks: [
    ...setup(), B("reload", "Refresh"), B("folder", "Choose another folder"), B("open", "Open folder"), ...status(),
    ...(s.games.length > 8 ? [{ type: "input", id: "search", label: "Search your games", value: s.query }] : []),
    ...(s.games.length ? [] : [T(`No GameCube or Wii games found in ${s.folder}.`)]),
    { type: "list", id: "game", items: shown.slice(0, 500).map((g) => ({
      id: g.path, title: g.name, subtitle: about(g), action: g.here ? (s.info.installed ? "Play" : "") : g.busy ? "" : "Download",
      more: g.here ? [{ id: "edit", label: "Details" }, { id: "pin", label: canPin(g) }] : g.busy ? [] : [{ id: "forget", label: "Remove from backup", confirm: LAST(g) }],
      ...(s.info.backup && g.here && !g.busy ? { on: g.saved, onLabel: "Back up" } : {}),
    })) },
    ...(s.hidden ? [T(`${count(s.hidden, "other file")} in this folder ${s.hidden === 1 ? "isn't" : "aren't"} a GameCube or Wii game.`)] : []),
    ...(saved.length ? [T(`${count(saved.length, "game")} in your backup, together ${size(saved.reduce((n, g) => n + g.size, 0))}. Never share that folder.`)] : []),
    ...(s.info.backup ? [] : [T("Choose a backup folder in Settings > Backup to also copy games to it.")]),
  ] }];
}

function gameTabs(g, back) {
  const c = g, tab = (id, title, blocks) => ({ id, title, blocks }), top = back ? [B("home", "‹ Back to games")] : [];
  if (!c.here || !c.ini) return [tab("info", "Game", [...top, ...(c.here || c.busy ? [] : [B("get", "Download from your backup", { main: true }), B("forget", "Remove from backup", { confirm: LAST(c) })]), ...status(), T(about(c))])];
  const locked = s.info.running ? [T("Dolphin is open. Close it to change something here.")] : [];
  const texturesOn = get(c.ini, "Video_Settings", "HiresTextures") === "True";
  return [
    tab("info", "Game", [...top, ...(s.info.installed ? [B("play", "Play", { main: true })] : setup()), B("pin", canPin(c)), ...status(),
      T([`${c.kind} · ${c.region} · ${c.id}`, `${c.path} · ${size(c.size)}`].join("\n")),
      ...(s.info.backup ? [c.busy ? T("This game is being copied. You can keep using OpenClient.") : { type: "toggle", id: "backup", label: `Keep a copy in your backup (${size(c.size)})`, value: c.saved }] : [])]),
    tab("saves", "Saves", [
      ...(c.kind === "GameCube" ? [B("import", "Add a downloaded save (.gci)")] : []), ...status(),
      ...(c.saves.length ? [] : [T("No saves yet. They appear here after you save in the game.")]),
      { type: "list", id: "save", items: c.saves.map((x) => ({ id: x.path, title: x.title, subtitle: x.about, more: [{ id: "delete", label: "Delete" }] })) },
      { type: "heading", text: "Save states" }, T("A save state is an exact moment, made in Dolphin with Shift+F1 to F8. It often stops working after an update of Dolphin, so also save in the game itself."),
      { type: "list", id: "state", items: c.states.map((x) => ({ id: x.path, title: x.title, subtitle: x.about, action: "Continue here", more: [{ id: "delete", label: "Delete" }] })) },
      ...(s.info.backup ? [T("Saves and save states are in your backup. You can switch that off in Settings > Backup.")] : [])]),
    tab("settings", "Settings", [...locked, ...status(), T(`These only count for ${c.name}. Controllers and everything else you set in Dolphin itself: start it with Launch.`),
      ...OPTIONS.map(([name, key, label, options]) => { const v = get(c.ini, name, key); return { type: "select", id: `opt:${name}:${key}`, label, value: v, options: Object.entries(v in options ? options : { ...options, [v]: `Something else (${v})` }).sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : 0)).map(([id, title]) => ({ id, title })) }; })]),
    tab("textures", "Textures", [...locked, ...status(),
      { type: "toggle", id: "textures", label: "Use texture packs for this game", value: texturesOn },
      B("texadd", "Add a small pack (.zip)"), B("texopen", "Open the texture folder"),
      T(`Large packs, or .7z files: unpack them yourself into the texture folder.`),
      { type: "list", id: "tex", items: c.textures.slice(0, 200).map((f) => ({ id: f.name, title: f.name, subtitle: f.dir ? "folder" : size(f.size), more: [{ id: "delete", label: "Delete" }] })) },
      ...(c.textures.length > 200 ? [T(`And ${c.textures.length - 200} more.`)] : [])]),
    tab("cheats", "Cheats", [...locked, ...(c.cheats ? [B("adding", c.adding ? "Close" : "Add your own code")] : []), ...status(), ...(c.cheats ? [
      ...(c.adding ? [T("Put the name on the first line, and the code below it. Codes only work for the same region and version of the game."),
        { type: "editor", id: "newAR", label: "Action Replay code", value: c.draft?.newAR ?? "", save: "Add code" }, { type: "editor", id: "newGecko", label: "Gecko code", value: c.draft?.newGecko ?? "", save: "Add code" }] : []),
      ...(c.cheats.length ? [] : [T("Dolphin knows no codes for this game. You can add your own.")]),
      { type: "list", id: "cheat", items: c.cheats.map((x) => ({ id: `${x.kind}|${x.name}`, title: x.name, subtitle: `${x.kind === "Gecko" ? "Gecko" : "Action Replay"}${x.mine ? " · added by you" : ""}`, on: x.on, more: x.mine ? [{ id: "delete", label: "Delete" }] : [] })) },
    ] : [B("cheats", "Show cheat codes", { main: true })])]),
    tab("shots", "Screenshots", [...status(), ...(c.shots.length ? [B("shotsopen", "Open folder")] : [T("No screenshots yet. Press F9 in Dolphin to make one.")]),
      { type: "images", id: "shot", items: c.shots.slice(0, 200).map((f) => ({ id: f.name, title: f.name, image: { root: "user", path: `ScreenShots/${c.id}/${f.name}` }, more: [{ id: "delete", label: "Delete" }] })) }]),
    tab("notes", "Notes", [...status(), { type: "editor", id: "notes", label: `Your notes about ${c.name}`, value: c.notes }]),
  ];
}

function draw() {
  const n = s.games.length, open = s.view === "game" && s.cur;
  openclient.render({ title: open ? s.cur.name : "", badge: n ? count(n, "game") : "", tabs: homeTabs(), tiles: s.cur ? { [s.cur.path]: gameTabs(s.cur) } : {} });
}

// ------------------------------------------------------------------ actions

/** OpenClient itself asks if you're sure. False means you changed your mind. */
const remove = (path) => call("fs.delete", { root: "user", paths: [path] });

openclient.on("action", ({ id, item, value, action }) => {
  const [what, name, key] = id.split(":"), c = s.cur, g = s.games.find((x) => x.path === item);
  switch (what) {
    case "folder": return work("Choose a folder...", async () => { if (await call("ui.pickFolder", { name: "roms", title: "The folder with your GameCube and Wii games" })) { await loadHome(); await tellDolphin().catch(() => {}); } });
    case "install": return work("", installApp);
    case "reload": return work("Reading your games...", loadHome);
    case "home": s.view = "home"; return work("Reading your games...", loadHome);
    case "open": return work("", () => call("ui.openFolder", { root: "roms", path: "" }));
    case "search": s.query = value; return draw();
    case "game":
      if (value !== undefined) return work("", () => backup(g, value));
      if (action === "pin") return work("", () => togglePin(g));
      if (action === "forget") return work("", () => backup(g, false));
      if (action === "edit") return work("Reading...", async () => { if (s.cur?.path !== item) s.cur = null; await loadGame(item); s.view = "game"; });
      return g.here ? work("Starting...", () => start(item)) : work("", async () => { await call("games.get", { path: item }); await loadHome(); });

    case "play": return work("Starting...", () => start(c.path));
    case "pin": return work("", () => togglePin(c));
    case "get": return work("", async () => { await call("games.get", { path: c.path }); await loadHome(); await loadGame(c.path); });
    case "forget": return work("", async () => { await backup(c, false); s.cur = null; s.view = "home"; });
    case "backup": return work("", async () => { await backup(c, value); await loadGame(c.path); });
    case "opt": return work("", () => change(c, (ini) => set(ini, name, key, value)));

    case "import": return work("Choose a save...", async () => {
      const region = { USA: "USA", Japan: "JAP", Korea: "JAP", Taiwan: "JAP" }[c.region] ?? "EUR";
      const f = await call("fs.import", { root: "user", path: `GC/${region}/Card A`, types: ["gci"] });
      if (!f) return;
      const own = await Promise.all(f.map(async (p) => ascii(await bytes("user", p, 0, 4), 0, 4) === c.four));
      await loadGame(c.path, "saves");
      s.note = own.every(Boolean) ? "The save is added." : "The save is added, but it belongs to another game or region, so it isn't in this list.";
    });
    case "save": case "state":
      if (action !== "delete") return work("Starting...", () => start(c.path, item));
      return work("Deleting...", async () => { closed(); if (await remove(item)) await loadGame(c.path, "saves"); });

    case "textures": return work("", () => change(c, (ini) => set(ini, "Video_Settings", "HiresTextures", value ? "True" : "")));
    case "texadd": return work("Choose a pack...", async () => {
      const f = await call("fs.import", { root: "user", path: `Load/Textures/${c.id}`, types: ["png", "dds"] });
      if (!f) return;
      await change(c, (ini) => set(ini, "Video_Settings", "HiresTextures", "True"));
      await loadGame(c.path, "textures");
      s.note = `Added ${count(f.length, "texture")} and switched them on.`;
    });
    case "texopen": return work("", async () => {
      await call("fs.writeText", { root: "user", path: `Load/Textures/${c.id}/${README}`, text: `Put the textures for ${c.name} in this folder. Folders inside it are fine too.\n` });
      await call("ui.openFolder", { root: "user", path: `Load/Textures/${c.id}` });
    });
    case "tex": return work("Deleting...", async () => { if (await remove(`Load/Textures/${c.id}/${item}`)) await loadGame(c.path, "textures"); });

    case "adding": c.adding = !c.adding; return draw();
    case "cheats": return work("Looking for codes...", () => loadCheats(c));
    case "cheat": return work("", async () => {
      const x = c.cheats.find((y) => `${y.kind}|${y.name}` === item);
      if (action === "delete") await removeCheat(c, x); else await switchCheat(c, x, value);
      await loadCheats(c);
    });
    case "newAR": case "newGecko": c.draft = { ...c.draft, [what]: value }; return value.trim() ? work("", () => addCheat(c, what === "newAR" ? "ActionReplay" : "Gecko", value)) : undefined;

    case "shotsopen": return work("", () => call("ui.openFolder", { root: "user", path: `ScreenShots/${c.id}` }));
    case "shot": return work("Deleting...", async () => { if (await remove(`ScreenShots/${c.id}/${item}`)) await loadGame(c.path, "shots"); });
    case "notes": return work("", async () => { await call("fs.writeText", { root: "user", path: `OpenClient/notes/${c.id}.txt`, text: value }); c.notes = value; });
  }
});

const idle = async () => { while (s.busy) await new Promise((r) => setTimeout(r, 100)); };
/** You opened one of our tiles on the main page. */
openclient.on("open", async ({ tile }) => { await idle(); await work("Reading...", async () => { if (s.cur?.path !== tile) s.cur = null; if (!s.games.some((g) => g.path === tile)) await loadHome(); await loadGame(tile); }); });
/** Dolphin started or closed, or a copy is done. */
openclient.on("refresh", async () => {
  await idle();
  await loadHome().catch((e) => { s.error = e.message; });
  if (s.cur) await loadGame(s.cur.path).catch(() => {});
  draw();
});

work("Reading your games...", loadHome);
