// Your Switch games in OpenClient, played with Ryubing. Also brings saves over from Ryujinx, Yuzu, Suyu and similar.
//
// This module contains no code from any emulator. It reads and writes their files, and starts Ryubing with its normal
// options. It never downloads games, and it never touches console keys or firmware: you add those in Ryubing yourself.
//
//   roms, roms2   folders with your games, which you choose
//   user          Ryubing's own folder
//   the others    old emulators. Only read, never changed
//
// About saves. Yuzu names the folder of a save after the game: nand/user/save/0000000000000000/<user>/<game>.
// Ryujinx and Ryubing number them: bis/user/save/<number>, and the file ExtraData0 in it says which game and user it is.
// The number of a game is different on every computer. So syncing those folders would mix up your games. Instead, we
// keep one copy per game in OpenClient/saves/<game>, and that's what goes in your backup.

const call = openclient.call;
const TYPES = /\.(nsp|xci|nca|nro|nso|pfs0)$/i;
const NOBODY = "0".repeat(32), DEFAULT_USER = "00000000000000010000000000000000";
const LOCAL = "OpenClient/local.json"; // only for this computer, stays out of the backup

const EMULATORS = [
  { root: "earlier", name: "Ryubing, from before this module", kind: "ryujinx" },
  { root: "ryujinx", name: "Ryujinx", kind: "ryujinx" },
  { root: "ryujinx_flatpak", name: "Ryujinx (Flatpak)", kind: "ryujinx" },
  { root: "yuzu", config: "yuzu_config", name: "Yuzu", kind: "yuzu", scale: true },
  { root: "suyu", config: "suyu_config", name: "Suyu", kind: "yuzu", scale: true },
  { root: "sudachi", config: "sudachi_config", name: "Sudachi", kind: "yuzu", scale: true },
  { root: "citron", config: "citron_config", name: "Citron", kind: "yuzu" },
  { root: "eden", config: "eden_config", name: "Eden", kind: "yuzu" },
];

/** Everything the screen depends on. Change it, then call draw(). */
const s = {
  busy: "", error: "", note: "", info: {}, view: "home", query: "",
  folder: null, games: [], extras: [], fresh: [], pinned: [], names: new Map(),
  saves: new Map(), // in Ryubing: "game:user" or "game:device" -> save
  local: { done: {}, want: {}, skip: {} }, waiting: [], both: [], shots: [],
  controls: null, face: {}, faceNow: "", swap: null, config: "", page: "system", gameConfig: "", setup: {}, trouble: {}, reports: [],
  sources: [], source: null, // other emulators, and the one you're looking at
  cur: null,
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
const bytes = async (root, path, offset, length) => Uint8Array.from(atob(await call("fs.readBytes", { root, path, offset, length })), (c) => c.charCodeAt(0));
const parse = (text) => { try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return null; } };
/** With a title, OpenClient says what it copies next to the progress bar. */
const copy = (from, path, keep = true, title = "") => call("fs.copy", { root: from.root, path: from.path, to: { root: "user", path }, keep, title });
const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.ceil(n / 1e3)} kB`);
const date = (sec) => new Date(sec * 1000).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const count = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const T = (text) => ({ type: "text", text });
const B = (id, label, more = {}) => ({ type: "button", id, label, ...more });
const join = (...p) => p.filter(Boolean).join("/");
/** Eight bytes as a number, written like 0100abcd00001000. */
const hex64 = (b, at) => new DataView(b.buffer, b.byteOffset).getBigUint64(at, true).toString(16).padStart(16, "0");

/** What's in a folder: how much, when it last changed, and a text that changes when anything in it does. */
async function look(root, path) {
  const out = { files: 0, size: 0, time: 0, print: "" }, lines = [];
  const walk = async (rel, depth) => { for (const f of await list(root, join(path, rel))) {
    const at = join(rel, f.name);
    if (f.dir) { if (depth < 12) await walk(at, depth + 1); continue; }
    out.files++; out.size += f.size; out.time = Math.max(out.time, f.time); lines.push(`${at}|${f.size}|${f.time}`);
  } };
  await walk("", 0);
  out.print = out.files ? `${out.files}:${out.size}:${out.time}:${lines.sort().reduce((h, l) => { for (let i = 0; i < l.length; i++) h = Math.imul(h ^ l.charCodeAt(i), 16777619); return h; }, 2166136261) >>> 0}` : "";
  return out;
}

// ------------------------------------------------------------------ saves

/** All saves of Ryujinx or Ryubing: which game, which user, and where the files are. */
async function ryujinxSaves(root, base) {
  const out = [];
  for (const f of await list(root, join(base, "bis/user/save"))) {
    if (!f.dir || !/^[0-9a-f]{16}$/i.test(f.name)) continue;
    const dir = join(base, "bis/user/save", f.name);
    let b = await bytes(root, `${dir}/ExtraData0`, 0, 0x40).catch(() => null);
    if (!b || b.length < 0x40 || b.every((x) => !x)) b = await bytes(root, `${dir}/ExtraData1`, 0, 0x40).catch(() => null);
    if (!b || b.length < 0x40) continue;
    const game = hex64(b, 0), user = hex64(b, 8) + hex64(b, 16), type = b[0x20]; // 1 = of a user, 3 = of the console
    if (type !== 1 && type !== 3) continue;
    // "0" is what was really saved. "1" is where a game is still writing.
    let at = `${dir}/0`, is = await look(root, at);
    if (!is.files) { const one = await look(root, `${dir}/1`); if (one.files) { at = `${dir}/1`; is = one; } }
    out.push({ key: `${game}:${type === 3 ? "device" : "user"}`, game, user: type === 3 ? NOBODY : user, dir, root, path: at, ...is });
  }
  return out;
}

async function yuzuSaves(root, base) {
  const top = join(base, "nand/user/save/0000000000000000"), out = [];
  for (const u of await list(root, top)) {
    if (!u.dir || !/^[0-9a-f]{32}$/i.test(u.name)) continue;
    for (const g of await list(root, `${top}/${u.name}`)) {
      if (!g.dir || !/^[0-9a-f]{16}$/i.test(g.name)) continue;
      const path = `${top}/${u.name}/${g.name}`, is = await look(root, path), game = g.name.toLowerCase();
      if (is.files) out.push({ key: `${game}:${u.name === NOBODY ? "device" : "user"}`, game, user: u.name.toLowerCase(), root, path, ...is });
    }
  }
  return out;
}

const lastUser = async (root, base) => String(parse(await read(root, join(base, "system/Profiles.json")))?.last_opened ?? DEFAULT_USER).toLowerCase();

/** Only while Ryubing is closed: it keeps its saves open. Both folders, so it can't fall back to an old one. */
async function putSave(from, to, keep = true) {
  await copy(from, `${to.dir}/0`, keep);
  await copy(from, `${to.dir}/1`, false);
}

const copyPath = (key) => `OpenClient/saves/${key.replace(":", "/")}`;
const saveLocal = () => call("fs.writeText", { root: "user", path: LOCAL, text: JSON.stringify(s.local) });

async function loadSaves() {
  const me = await lastUser("user", "");
  s.saves = new Map((await ryujinxSaves("user", "")).filter((x) => x.user === me || x.user === NOBODY).map((x) => [x.key, x]));
}

/** Keeps the copy per game the same as the save, in the direction where something changed. */
async function settle() {
  s.waiting = []; s.both = [];
  const copies = new Map();
  for (const g of await list("user", "OpenClient/saves")) if (g.dir) for (const k of ["user", "device"]) { const key = `${g.name}:${k}`, is = await look("user", copyPath(key)); if (is.files) copies.set(key, { root: "user", path: copyPath(key), ...is }); }
  if (s.info.running || !s.info.copy) return;
  const { done, want, skip } = s.local, before = JSON.stringify(s.local);
  for (const key of new Set([...s.saves.keys(), ...copies.keys(), ...Object.keys(want)])) {
    const save = s.saves.get(key), other = copies.get(key), was = done[key];
    try {
      // You picked this one earlier, but the game had no place for it yet. Now it has.
      if (want[key]) {
        if (!save) { s.waiting.push({ key, ...want[key], asked: true }); continue; }
        await putSave({ root: want[key].root, path: want[key].path }, save);
        s.note = `The save of ${nameOf(key)} is in Ryubing now.`;
        delete want[key];
        Object.assign(save, await look("user", `${save.dir}/0`), { path: `${save.dir}/0` });
        await copy(save, copyPath(key), false); done[key] = save.print;
        continue;
      }
      if (!save) { if (other && skip[key] !== other.print) s.waiting.push({ key, root: "user", path: other.path, time: other.time, print: other.print }); continue; }
      if (save.files && other && save.print === other.print) { done[key] = save.print; continue; }
      if (save.files && (!other || other.print === was)) { await copy(save, copyPath(key), false); done[key] = save.print; continue; }
      if (other && (!save.files || save.print === was)) { await putSave(other, save); Object.assign(save, other, { path: `${save.dir}/0` }); done[key] = other.print; continue; }
      if (other && save.files) s.both.push({ key, here: save.time, there: other.time, other });
    } catch (e) { s.error = `${nameOf(key)}: ${e.message}`; }
  }
  for (const key of s.saves.keys()) if (s.saves.get(key).files) await remember(key);
  if (JSON.stringify(s.local) !== before) await saveLocal();
}

// ------------------------------------------------------------------ games

const TITLES = "OpenClient/names.json";
const fromFile = (path) => path.split("/").pop().replace(TYPES, "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[_\s]+/g, " ").trim() || path;
const idOf = (key) => key.split(":")[0];
const nameOf = (key) => s.names.get(idOf(key)) || s.games.find((g) => g.id === idOf(key))?.name || `Game ${idOf(key).toUpperCase()}`;
const plain = (t) => t.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
const known = new Map();

/** The id of a game is often in the file name. In an .nsp, the names of the files inside can tell it too. */
async function identify(root, path) {
  const inName = path.match(/\[(0[01][0-9a-f]{14})\]/i);
  if (inName) return inName[1].toLowerCase();
  if (!/\.(nsp|pfs0)$/i.test(path)) return "";
  const h = await bytes(root, path, 0, 16);
  if (String.fromCharCode(...h.subarray(0, 4)) !== "PFS0") return "";
  const v = new DataView(h.buffer), start = 16 + v.getUint32(4, true) * 24, length = v.getUint32(8, true);
  if (length > 1 << 20) return "";
  return new TextDecoder().decode(await bytes(root, path, start, length)).match(/(0[01][0-9a-f]{14})[0-9a-f]{16}\.tik/i)?.[1].toLowerCase() ?? "";
}

/** Ryubing writes the name of every game that it knows. Your other computers may know more. */
async function loadNames() {
  for (const [id, name] of Object.entries(parse(await read("user", TITLES)) ?? {})) s.names.set(id, String(name));
  await titlesOf("user", "");
}
async function titlesOf(root, base) {
  for (const g of await list(root, join(base, "games"))) {
    const id = g.name.toLowerCase();
    if (!g.dir || !/^[0-9a-f]{16}$/.test(id) || s.names.has(id)) continue;
    const title = parse(await read(root, join(base, "games", g.name, "gui/metadata.json")))?.title;
    if (title) s.names.set(id, String(title).slice(0, 200));
  }
}
let written = null;
/** The copies in your backup only have a number, so keep the names with them. */
async function remember(key) {
  const id = idOf(key), name = s.names.get(id) || s.games.find((g) => g.id === id)?.name;
  written ??= parse(await read("user", TITLES)) ?? {};
  if (!name || written[id] === name) return;
  written[id] = name;
  await call("fs.writeText", { root: "user", path: TITLES, text: JSON.stringify(written) });
}

async function filesIn(root, path, depth = 0) {
  const out = [];
  for (const f of await list(root, path)) {
    const at = join(path, f.name);
    if (f.dir) { if (depth < 4) out.push(...await filesIn(root, at, depth + 1)); }
    else if (TYPES.test(f.name)) out.push({ root, path: at, size: f.size, here: true, saved: false });
  }
  return out;
}

async function loadHome() {
  s.info = await call("system.info");
  const g = await call("games.list");
  s.folder = g.folder;
  s.local = { done: {}, want: {}, skip: {}, ...parse(await read("user", LOCAL)) };
  written = null;
  await loadNames();
  const all = [...g.games.filter((x) => TYPES.test(x.path)).map((x) => ({ ...x, root: "roms" })), ...await filesIn("roms2", "")], games = [];
  s.extras = [];
  for (const x of all) {
    const key = `${x.root}/${x.path}|${x.size}`;
    if (!known.has(key)) known.set(key, x.here ? await identify(x.root, x.path).catch(() => "") : (x.path.match(/\[(0[01][0-9a-f]{14})\]/i)?.[1] ?? "").toLowerCase());
    let id = known.get(key);
    // Updates and extra content have their own number, and can't be started.
    if ((id && !id.endsWith("000")) || (!id && /\b(update|dlc)\b/i.test(x.path))) { s.extras.push({ ...x, id }); continue; }
    const file = fromFile(x.path);
    if (!id) id = [...s.names].find(([, n]) => plain(n) === plain(file))?.[0] ?? "";
    games.push({ ...x, ref: `${x.root}/${x.path}`, id, name: s.names.get(id) || file });
  }
  s.games = games.sort((a, b) => a.name.localeCompare(b.name));
  await firstConfig().catch(() => {});
  await tellRyubing().catch(() => {});
  await findNew();
  await loadSaves();
  await settle();
  await settleSwap().catch((e) => { s.error = `Controls: ${e.message}`; });
  await settleControls().catch((e) => { s.error = `Controls: ${e.message}`; });
  s.config = await read("user", "Config.json");
  await followNormal().catch(() => {});
  await settleFaces().catch((e) => { s.error = `Controls: ${e.message}`; });
  await compareSetups().then(loadReports).catch((e) => { s.error = `Advice: ${e.message}`; });
  s.shots = (await list("user", "screenshots")).filter((f) => /\.(png|jpe?g)$/i.test(f.name)).sort((a, b) => b.time - a.time);
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.ref) });
}

const notesPath = (g) => `OpenClient/notes/${(g.id || g.name).replace(/[^\p{L}\p{N}-]+/gu, "_")}.txt`;
async function loadGame(ref) {
  const g = s.games.find((x) => x.ref === ref);
  if (!g) { s.cur = null; s.view = "home"; return; }
  s.gameConfig = g.id ? await read("user", gameFile(g.id)) : "";
  s.cur = { ...g, cache: g.id ? (await list("user", `games/${g.id}/cache`)).filter((f) => f.dir).map((f) => f.name) : [], modList: g.id ? await findMods(g.id) : [], notes: await read("user", notesPath(g)), mods: g.id ? (await list("user", `mods/contents/${g.id}`)).filter((f) => f.dir) : [] };
}

const canStart = () => { if (!s.info.installed) throw new Error("Install Ryubing first."); };
async function start(g) { canStart(); await call("process.launch", { args: g ? [`{${g.root}}/${g.path}`] : [], ...(g ? { title: g.name } : {}) }); }
async function togglePin(g) {
  if (s.pinned.includes(g.ref)) await call("library.unpin", { id: g.ref });
  else await call("library.pin", { id: g.ref, title: g.name, subtitle: "In Ryubing", artwork: g.name, args: [`{${g.root}}/${g.path}`] });
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.ref) });
}

// ------------------------------------------------------------------ Ryubing's settings

const LANGUAGES = ["Japanese", "AmericanEnglish", "French", "German", "Italian", "Spanish", "Chinese", "Korean", "Dutch", "Portuguese", "Russian", "Taiwanese", "BritishEnglish", "CanadianFrench", "LatinAmericanSpanish", "SimplifiedChinese", "TraditionalChinese", "BrazilianPortuguese"];
const REGIONS = ["Japan", "USA", "Europe", "Australia", "China", "Korea", "Taiwan"];
const SCALES = { 2: 1, 4: 2, 5: 3, 6: 4 }; // Yuzu's number -> how many times larger. Ryubing has no 0.75x, 5x and so on
const yes = (v) => (/^(true|1)$/i.test(v) ? true : /^(false|0)$/i.test(v) ? false : undefined);
const SETTINGS = [
  { key: "res_scale", title: "Resolution", from: "resolution_setup", read: (v, e) => (e.scale ? SCALES[v] : undefined), show: (v) => (v === -1 ? "your own number" : `${v}x`) },
  { key: "system_language", title: "Language of the console", from: "language_index", read: (v) => LANGUAGES[v] },
  { key: "system_region", title: "Region of the console", from: "region_index", read: (v) => REGIONS[v] },
  { key: "docked_mode", title: "Docked mode", from: "use_docked_mode", read: yes },
  { key: "start_fullscreen", title: "Start in full screen", from: "fullscreen", read: yes },
];
const shown = (x, v) => (v === undefined ? "unknown" : x.show ? x.show(v) : v === true ? "on" : v === false ? "off" : String(v).replace(/([a-z])([A-Z])/g, "$1 $2"));

/** One value at the top level of Config.json. We change only that text: some numbers in it are too large for JavaScript. */
const spot = (key) => new RegExp(`^( {2}|\\t)"${key}":[ \\t]*("(?:[^"\\\\]|\\\\.)*"|\\[[^\\]]*\\]|-?[\\w.+-]+)`, "m");
const getSetting = (text, key) => { const at = listSpot(text, key); return parse(at ? text.slice(...at) : text.match(spot(key))?.[2] ?? "") ?? undefined; };
/** Changes one line in the text of a settings file, and nothing else. `after`: if a version of Ryubing didn't write this line
 *  yet, it comes after that one. */
function putIn(text, key, change, after) {
  const bad = () => new Error("Ryubing's settings file has something in it that this module doesn't understand. Nothing was changed.");
  const at = listSpot(text, key); // names of folders can have [ and ] in them
  let next;
  if (at) next = text.slice(0, at[0]) + JSON.stringify(change(getSetting(text, key))) + text.slice(at[1]);
  else if (spot(key).test(text)) { const value = JSON.stringify(change(getSetting(text, key))); next = text.replace(spot(key), (_, space) => `${space}"${key}": ${value}`); }
  else if (after) { const [, end] = listSpot(text, after); next = `${text.slice(0, end)},\n  "${key}": ${JSON.stringify(change(undefined))}${text.slice(end)}`; }
  else throw new Error("Start Ryubing once and close it. Then it makes its settings.");
  if (parse(next) === null) throw bad();
  return next;
}
async function setSetting(key, change, fill, after) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const text = await read("user", "Config.json"), next = putIn(text, key, change, after);
  await call("fs.writeText", { root: "user", path: "Config.json", text: next, ...(fill ? { fill: true } : {}) });
}
const samePath = (a, b) => a.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase() === b.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
const once = (l) => l.filter((x, i) => l.findIndex((y) => samePath(x, y)) === i);
/** The folders where Ryubing looks for games, and those for updates and DLC. We use the same ones for both. */
const LISTS = ["game_dirs", "autoload_dirs"];
/** You may have pointed Ryubing to only the folder with updates, inside the one with everything. That's fine too. */
const within = (a, b) => { const p = (x) => `${x.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase()}/`; return p(a).startsWith(p(b)); };
/** Tells Ryubing about your folders. OpenClient fills in {roms}. Only once Ryubing has made its settings. */
async function tellRyubing() {
  if (s.info.running) return;
  const told = (s.local.told ??= {}), before = JSON.stringify(told);
  for (const root of ["roms", "roms2"]) {
    if (root === "roms" ? !s.folder : !(await list(root, "")).length) continue;
    const text = await read("user", "Config.json"), where = root === "roms" ? s.folder : told[root];
    for (const key of LISTS) {
      const now = getSetting(text, key);
      if (!Array.isArray(now) || (where && now.some((d) => samePath(d, where) || (key === "autoload_dirs" && within(d, where))))) continue;
      await setSetting(key, (l) => [...l, `{${root}}`], true);
      await setSetting(key, (l) => { told[root] = l.at(-1); return once(l); });
    }
  }
  if (JSON.stringify(told) !== before) await saveLocal();
}

/** The game that an update or DLC belongs to. A game has room for 8192 numbers, and its own is the first. */
const gameOf = (id) => (BigInt(`0x${id}`) & ~0x1fffn).toString(16).padStart(16, "0");
/** Updates and DLC of a game that can be in your backup. Only from your first folder, like the games themselves. */
const extrasOf = (g) => (g.id ? s.extras.filter((x) => x.root === "roms" && x.id && gameOf(x.id) === g.id) : []);
/** Brings a game here, with the updates and DLC that you kept with it. */
async function getGame(g) {
  if (!g.here) await call("games.get", { path: g.path });
  for (const x of extrasOf(g)) if (!x.here && x.saved && !x.busy) await call("games.get", { path: x.path });
}
async function forgetGame(g) {
  await call("games.forget", { path: g.path });
  if (!g.here) for (const x of extrasOf(g)) if (!x.here && x.saved) await call("games.forget", { path: x.path });
}
/** What goes in your backup, in words. */
function extraBlocks(g) {
  const all = extrasOf(g), here = all.filter((x) => x.here), away = all.filter((x) => !x.here && x.saved), sum = (l) => size(l.reduce((n, x) => n + (x.here ? x.size : x.saved_size ?? x.size), 0));
  if (all.some((x) => x.busy)) return [T("Its updates and DLC are being copied. You can keep using OpenClient.")];
  return [...(here.length ? [{ type: "toggle", id: "extras", label: `Also keep its ${count(here.length, "update or DLC file", "update and DLC files")} (${sum(here)})`, value: here.every((x) => x.saved) }] : []),
    ...(away.length ? [B("getextras", `Download ${count(away.length, "update or DLC file", "update and DLC files")} from your backup (${sum(away)})`)] : []),
    T("Saves and mods always go in your backup by themselves. For the game itself and its updates and DLC you choose, because those can be big.")];
}
const texts = (x) => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).flatMap(texts) : []);
/** Ryubing only looks for updates and DLC when you open it without a game. This finds the ones it doesn't know yet. */
async function findNew() {
  const out = [], knows = new Map();
  for (const x of s.extras) {
    const id = x.id && gameOf(x.id);
    if (!x.here || !/\.nsp$/i.test(x.path) || !s.games.some((g) => g.id === id && g.here)) continue;
    if (!knows.has(id)) {
      const all = [];
      for (const f of ["updates.json", "dlc.json"]) all.push(...texts(parse(await read("user", `games/${id}/${f}`))));
      knows.set(id, new Set(all.map((t) => t.split(/[\\/]/).pop())));
    }
    if (!knows.get(id).has(x.path.split("/").pop())) out.push({ ...x, game: id });
  }
  s.fresh = out;
}

// ------------------------------------------------------------------ the same controls on all your computers
//
// Two sets: "pad" for every kind of controller, and "keys" for keyboard and mouse. A set only has the layout: which button
// does what. The name of the device stays on each computer, because it's different everywhere. Things that only some
// controllers have, like back buttons and gyro, stay too. The sets are in OpenClient/controls and go in your backup.
// This part is the same in the modules for Dolphin and Ryubing. readControls and writeControls are different.

const KINDS = { pad: "Controllers and Steam Deck", keys: "Mouse and keyboard" };
const setFile = (kind) => `OpenClient/controls/${kind}.json`;
const print = (slots) => JSON.stringify(Object.keys(slots).sort().map((n) => [n, Object.entries(slots[n].keys).sort(([a], [b]) => (a < b ? -1 : 1))]));
const both = (a, b) => Object.keys(a).filter((n) => b[n]);
/** Does the same button do something else? Only for players that are in both, and never about what stays on one device. */
const differ = (a, b) => both(a, b).some((n) => {
  const x = a[n], y = b[n], own = new Set([...x.own, ...y.own]);
  return [...new Set([...Object.keys(x.keys), ...Object.keys(y.keys)])].some((k) => !own.has(k) && x.keys[k] !== y.keys[k]);
});

/** This computer's controls go to the others. What only another device has, stays in the set for that one. */
async function shareControls(kind, here, there, l) {
  const slots = { ...there };
  for (const [n, x] of Object.entries(here)) {
    const old = there?.[n], keys = { ...x.keys };
    for (const k of x.own) if (old && k in old.keys) keys[k] = old.keys[k];
    slots[n] = { keys, own: [...new Set([...x.own, ...(old?.own ?? [])])].filter((k) => !(k in keys)).sort() };
  }
  await call("fs.writeText", { root: "user", path: setFile(kind), text: JSON.stringify({ slots }, null, 1) });
  l[kind] = { ...l[kind], here: print(here), there: print(slots) };
}
/** The controls of your other computers come here. */
async function takeControls(kind, here, there, l) {
  const old = structuredClone(here), change = {};
  for (const n of both(here, there)) {
    const x = here[n], y = there[n], set = {}, gone = [];
    for (const [k, v] of Object.entries(y.keys)) if (!x.own.includes(k) && x.keys[k] !== v) set[k] = v;
    for (const k of Object.keys(x.keys)) if (!(k in y.keys) && !y.own.includes(k)) gone.push(k);
    if (Object.keys(set).length || gone.length) change[n] = { set, gone };
  }
  if (Object.keys(change).length) await writeControls(kind, change);
  const now = (await readControls())?.[kind] ?? here;
  l[kind] = { ...l[kind], here: print(now), there: print(there), before: old };
}

/** Looks what changed since the last time, and brings that to the other side. */
async function settleControls() {
  const l = (s.local.controls ??= {}), before = JSON.stringify(l);
  s.controls = { ask: {}, off: !!l.off, has: {}, waits: {}, odd: [] };
  const all = await readControls();
  await loadFace();
  s.controls.odd = all.odd;
  for (const kind of Object.keys(KINDS)) {
    const here = all[kind], text = await read("user", setFile(kind)), there = toJson(text)?.slots ?? null;
    s.controls.has[kind] = Object.keys(here).length > 0;
    s.controls.waits[kind] = !s.controls.has[kind] && !!there;
    if (!s.controls.has[kind] || l.off || s.info.running) continue;
    if (!there) { if (!untouched(kind, here)) await shareControls(kind, here, null, l); continue; }
    if (!differ(here, there)) {
      if (Object.keys(here).some((n) => !there[n])) await shareControls(kind, here, there, l); else l[kind] = { ...l[kind], here: print(here), there: print(there) };
      continue;
    }
    const was = l[kind], mine = was?.here !== print(here), theirs = was?.there !== print(there);
    if (!was && untouched(kind, here)) await takeControls(kind, here, there, l);
    else if (!was || (mine && theirs)) s.controls.ask[kind] = true;
    else if (mine) await shareControls(kind, here, there, l);
    else await takeControls(kind, here, there, l);
  }
  if (JSON.stringify(l) !== before) await saveLocal();
  s.faceNow = faceOf((await readControls()).pad) || NO_PAD();
}
async function chooseControls(kind, mine) {
  if (s.info.running) throw new Error(`Close ${APP} first.`);
  const l = s.local.controls, here = (await readControls())[kind], there = toJson(await read("user", setFile(kind))).slots;
  if (mine) await shareControls(kind, here, there, l); else await takeControls(kind, here, there, l);
  await saveLocal(); await settleControls();
  s.note = mine ? "Your other computers get the controls of this one." : "This computer now has the same controls as your other ones.";
}
async function undoControls(kind) {
  if (s.info.running) throw new Error(`Close ${APP} first.`);
  const l = s.local.controls, old = l[kind].before, there = toJson(await read("user", setFile(kind)))?.slots;
  await takeControls(kind, (await readControls())[kind], old, l);
  if (!l.off) await shareControls(kind, (await readControls())[kind], there, l);
  await saveLocal(); await settleControls();
  s.note = "The controls from before are back.";
}

// A, B, X and Y sit in other places on a Nintendo controller than on an Xbox one. So you choose what counts: the letter, or the
// place. That changes those four buttons in the set above, and so on all your computers. FACES is different per module.
const FACE_FILE = "OpenClient/controls/letters.json", WAYS = ["letters", "place"];
const loadFace = async () => { s.face = (s.local.controls?.off ? s.local.face : toJson(await read("user", FACE_FILE))) ?? {}; };
async function saveFace(face) {
  s.face = face;
  if (s.local.controls?.off) { s.local.face = face; await saveLocal(); } else await call("fs.writeText", { root: "user", path: FACE_FILE, text: JSON.stringify(face, null, 1) });
}
/** "letters", "place", "own" if you chose something else yourself, or "" without a controller. */
function faceOf(pad) {
  const all = Object.entries(pad).flatMap(([n, x]) => Object.entries(FACES(n, x.keys)).map(([k, v]) => [x.keys[k], v]));
  return all.length ? WAYS.find((w, i) => all.every(([now, v]) => now === v[i])) ?? "own" : "";
}
async function setFace(way) {
  if (s.info.running) throw new Error(`Close ${APP} first.`);
  if (!WAYS.includes(way)) return;
  const change = {};
  for (const [n, x] of Object.entries((await readControls()).pad)) { const set = Object.fromEntries(Object.entries(FACES(n, x.keys)).map(([k, v]) => [k, v[WAYS.indexOf(way)]])); if (Object.keys(set).length) change[n] = { set, gone: [] }; }
  if (Object.keys(change).length) await writeControls("pad", change);
  await saveFace({ ...s.face, all: way });
  await loadHome();
  s.note = way === "letters" ? "Now the letters count. A in the game is A on your controller." : "Now the place counts, like on a Nintendo controller.";
}
const FACE_NAMES = { letters: "By letter: A in the game is A on your controller", place: "By place: where Nintendo has that button" };
function faceBlocks() {
  const now = s.faceNow;
  if (!now) return [];
  if (s.info.running) return [T(`The buttons A, B, X and Y: ${FACE_NAMES[now]?.split(":")[0].toLowerCase() ?? "your own choice"}. Close ${APP} to change it.`)];
  return [{ type: "select", id: "face", label: "The buttons A, B, X and Y", value: now, options: Object.entries({ ...FACE_NAMES, ...(now === "own" ? { own: "The buttons that you chose yourself" } : {}) }).map(([id, title]) => ({ id, title })) },
    T(`${FACE_TEXT} Do the buttons feel swapped? Then choose the other one.`)];
}

function controlsTab() {
  const c = s.controls, l = s.local.controls ?? {}, blocks = [...status(), ...faceBlocks(),
    { type: "toggle", id: "ctloff", label: "Use the same controls on all my computers", value: !c?.off },
    T(`Change a button in ${APP} on one computer, and your others get it too, after they sync. Every computer keeps using its own controller.`)];
  if (s.info.running) blocks.push(T(`${APP} is open. Your controls are compared after you close it.`));
  if (!s.info.backup) blocks.push(T("Your other computers can only get these controls if you choose a backup folder in Settings > Backup."));
  for (const [kind, title] of c && !c.off ? Object.entries(KINDS) : []) {
    blocks.push({ type: "heading", text: title });
    if (c.ask[kind]) blocks.push(T("The controls here are different from those on your other computers. Which ones do you want everywhere?"), B(`ctlmine:${kind}`, "The ones of this computer"), B(`ctltheirs:${kind}`, "The ones of my other computers"));
    else blocks.push(T(c.has[kind] ? (s.info.running ? "In use on this computer." : "The same on all your computers.") : c.waits[kind] ? WAITS[kind] : "Not used on this computer yet."));
    if (l[kind]?.before && !c.ask[kind]) blocks.push(B(`ctlundo:${kind}`, "Bring back the controls from before"));
  }
  if (c?.odd.length) blocks.push(T(`These stay on this computer, because other devices don't know them: ${c.odd.slice(0, 12).join(", ")}${c.odd.length > 12 ? " and more" : ""}.`));
  return { id: "controls", title: "Controls", blocks };
}
const controlsAction = (what, name, value) => (what === "face" ? work("", () => setFace(value)) : what === "ctloff" ? work("", async () => { (s.local.controls ??= {}).off = !value; await saveLocal(); await settleControls(); })
  : what === "ctlundo" ? work("", () => undoControls(name)) : work("", () => chooseControls(name, what === "ctlmine")));

// Ryubing has one list with every player: the device, and what each button does.
const APP = "Ryubing", toJson = parse;
const WAITS = { pad: "Your other computers have controls for a controller. Choose your controller once in Ryubing (Options > Settings > Input), and close it. Then they come here.", keys: "Your other computers have controls for a keyboard. Choose the keyboard once in Ryubing's settings, and they come here." };
/** Belongs to the device itself, like how worn out a stick is. */
const DEVICE = /^(id|name|version|backend|controller_type|player_index|enable_dynamic_gamepad_swap|deadzone_(left|right)|range_(left|right)|trigger_threshold)$|^(motion|led)\b/;
const ONLY_SOME = /^(Paddle\d|Misc\d|Touchpad|Single\w+)$/;
const kindOf = (x) => (/^Gamepad/.test(x.backend) ? "pad" : x.backend === "WindowKeyboard" ? "keys" : "");

/** [by letter, by place], for the buttons of an Xbox-like controller. Ryubing looks at the letters that are on it. */
const FACES = (_, keys) => ("right_joycon.button_a" in keys ? { "right_joycon.button_a": ["A", "B"], "right_joycon.button_b": ["B", "A"], "right_joycon.button_x": ["X", "Y"], "right_joycon.button_y": ["Y", "X"] } : {});
const NO_PAD = () => "", FACE_TEXT = "Switch games show the letters of Nintendo, where A is on the right and B at the bottom. On most other controllers it's the other way around.";

// Ryubing listens to one device per player. "Dynamic Input Swap" makes it listen to the keyboard and your controllers, and
// use the one you touched last. It has two switches for that and a list of devices, so all three have to fit.
const MY_KEYS = "OpenClient", KEY_FILE = `profiles/keyboard/${MY_KEYS}.json`; // your own keys, as a profile of Ryubing
const SWAP = "player_input_assignments";
const STANDARD_KEYS = { left_joycon_stick: { stick_up: "W", stick_down: "S", stick_left: "A", stick_right: "D", stick_button: "F" }, right_joycon_stick: { stick_up: "I", stick_down: "K", stick_left: "J", stick_right: "L", stick_button: "H" },
  left_joycon: { button_minus: "Minus", button_l: "E", button_zl: "Q", button_sl: "Unbound", button_sr: "Unbound", dpad_up: "Up", dpad_down: "Down", dpad_left: "Left", dpad_right: "Right" },
  right_joycon: { button_plus: "Plus", button_r: "U", button_zr: "O", button_sl: "Unbound", button_sr: "Unbound", button_x: "C", button_b: "X", button_y: "V", button_a: "Z" } };
const STANDARD_PAD = { left_joycon_stick: { joystick: "Left", invert_stick_x: false, invert_stick_y: false, rotate90_cw: false, stick_button: "LeftStick" }, right_joycon_stick: { joystick: "Right", invert_stick_x: false, invert_stick_y: false, rotate90_cw: false, stick_button: "RightStick" },
  deadzone_left: 0.1, deadzone_right: 0.1, range_left: 1, range_right: 1, trigger_threshold: 0.5, motion: { motion_backend: "GamepadDriver", sensitivity: 100, gyro_deadzone: 1, enable_motion: true },
  rumble: { strong_rumble: 1, weak_rumble: 1, enable_rumble: false, use_hdrumble: false }, led: { enable_led: false, turn_off_led: false, use_rainbow: false, led_color: 0 },
  left_joycon: { button_minus: "Back", button_l: "LeftShoulder", button_zl: "LeftTrigger", button_sl: "SingleLeftTrigger0", button_sr: "SingleRightTrigger0", dpad_up: "DpadUp", dpad_down: "DpadDown", dpad_left: "DpadLeft", dpad_right: "DpadRight" },
  right_joycon: { button_plus: "Start", button_r: "RightShoulder", button_zr: "RightTrigger", button_sl: "SingleLeftTrigger1", button_sr: "SingleRightTrigger1", button_x: "Y", button_b: "A", button_y: "X", button_a: "B" } };
const keyboardOne = (keys) => ({ ...structuredClone(keys), version: 1, backend: "WindowKeyboard", id: "0", name: "All Keyboards", controller_type: "ProController", player_index: "Player1", enable_dynamic_gamepad_swap: false });

// Steam shows every controller to games as its own "virtual" one, also the buttons of a Steam Deck and a controller that you
// connect to it. That one has the same number on every computer, so we know it before Ryubing has seen it. A device that
// isn't there does no harm: Ryubing skips it. The last two are the Deck's buttons without Steam. The numbers are from SDL.
const VIRTUAL = { windows: "03000000de280000ff11000000007801", linux: "03000000de280000ff11000001000000" };
const DECK_ITSELF = ["03000000de2800000512000011010000", "03000000de2800000512000000016800"];
/** SDL's number, the way Ryubing writes it. `n`: the first, second... of the same kind. */
const padId = (g, n = 0) => `${n}-000000${g.slice(0, 2)}-${g.slice(10, 12)}${g.slice(8, 10)}-${g.slice(14, 16)}${g.slice(12, 14)}-${g.slice(16, 20)}-${g.slice(20)}`;
const steamPads = () => (VIRTUAL[s.info.os] ? [...[0, 1, 2, 3].map((n) => padId(VIRTUAL[s.info.os], n)), ...(s.info.os === "linux" ? DECK_ITSELF.map((g) => padId(g)) : [])] : []);

const partsOf = (keys, shape) => { const out = structuredClone(shape); for (const [k, v] of Object.entries(keys ?? {})) { const path = k.split("."), last = path.pop(), o = path.reduce((x, p) => x?.[p], out); if (o && typeof o[last] === typeof v) o[last] = v; } return out; };
const sharedKeys = async (kind) => (s.local.controls?.off ? null : toJson(await read("user", setFile(kind)))?.slots?.Player1?.keys ?? null);

/** Player 1. `fresh`: Ryubing was never told what to do with several devices. */
async function swapNow() {
  const text = await read("user", "Config.json"), all = getSetting(text, "input_config"), lists = getSetting(text, SWAP);
  const mine = Array.isArray(lists) ? lists.find((x) => x.player_index === "Player1") : null;
  return { can: Array.isArray(all), on: !!mine?.enable_dynamic_input_swap, fresh: !mine };
}
async function setSwap(on) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const text = await read("user", "Config.json"), all = getSetting(text, "input_config"), lists = getSetting(text, SWAP) ?? [];
  let one = all.find((x) => x.player_index === "Player1"), profile = await read("user", KEY_FILE);
  if (on) {
    const isPad = kindOf(one ?? {}) === "pad", here = (await readControls()).keys;
    // Did you choose keys here yourself? Then those stay, and the Controls tab asks which ones you want everywhere.
    const keys = Object.keys(here).length && !untouched("keys", here) ? null : await sharedKeys("keys");
    // Player 1 becomes a controller in the list, so your keys move to a profile. Ryubing uses both.
    if (!profile && (keys || !isPad)) {
      profile = JSON.stringify(keyboardOne(keys ? partsOf(keys, STANDARD_KEYS) : one ? Object.fromEntries(Object.keys(STANDARD_KEYS).map((k) => [k, one[k] ?? STANDARD_KEYS[k]])) : STANDARD_KEYS), null, 2);
      await call("fs.writeText", { root: "user", path: KEY_FILE, text: profile });
    }
    if (!isPad && steamPads().length) one = { ...partsOf(await sharedKeys("pad"), STANDARD_PAD), version: 1, backend: "GamepadSDL3", id: steamPads()[0], name: "Steam Controller (0)", controller_type: one?.controller_type ?? "ProController", player_index: "Player1" };
    else one ??= keyboardOne(STANDARD_KEYS);
  }
  if (one) one = { ...one, enable_dynamic_gamepad_swap: on };
  const old = lists.find((x) => x.player_index === "Player1") ?? { player_index: "Player1", devices: [] };
  // Not the controller of player 2.
  const others = new Set([...all, ...lists.flatMap((x) => (x.devices ?? []).map((d) => ({ player_index: x.player_index, id: d.type === "Controller" ? d.id : "" })))].filter((x) => x.player_index !== "Player1").map((x) => x.id));
  const devices = (old.devices ?? []).filter((d) => d.type !== "Controller" || d.id === one?.id || !(others.has(d.id) && steamPads().includes(d.id))).map((d) => ({ ...d }));
  const need = (type, id) => { let d = devices.find((x) => x.type === type && (type === "Keyboard" || x.id === id)); if (!d) devices.push(d = { type, id, profile_name: null }); return d; };
  if (kindOf(one ?? {}) === "pad") need("Controller", one.id);
  if (on) {
    for (const id of steamPads()) if (!others.has(id)) need("Controller", id);
    const k = need("Keyboard", "0");
    if (profile && !k.profile_name) k.profile_name = MY_KEYS;
  }
  const mine = { ...old, enable_dynamic_input_swap: on, devices };
  const input = [...(one ? [one] : []), ...all.filter((x) => x.player_index !== "Player1")], next = [mine, ...lists.filter((x) => x.player_index !== "Player1")];
  if (JSON.stringify(input) !== JSON.stringify(all)) await setSetting("input_config", () => input);
  if (JSON.stringify(next) !== JSON.stringify(lists)) await setSetting(SWAP, () => next, false, "input_config");
}
/** On by itself. Did you turn it off, here or in Ryubing? Then it stays off. */
async function settleSwap() {
  s.swap = await swapNow();
  if (s.info.running || !s.swap.can || s.local.swap === false) return;
  const off = s.local.swap === true && !s.swap.on && !s.swap.fresh;
  if (!off) await setSwap(true);
  if (s.local.swap !== !off) { s.local.swap = !off; await saveLocal(); }
  s.swap = await swapNow();
}
const withSwap = (tab) => ({ ...tab, blocks: [...swapBlocks(), ...tab.blocks] });
function swapBlocks() {
  if (!s.swap?.can) return [];
  if (s.info.running) return [T(`Keyboard and controller at the same time: ${s.swap.on ? "on" : "off"}. Close Ryubing to change it.`)];
  return [{ type: "toggle", id: "swap", label: "Keyboard and controller both work", value: s.swap.on }, T("Player 1 uses the one you touched last. Every controller that you use through Steam works right away, also the buttons of a Steam Deck. Do you use a controller without Steam? Then choose it once in Ryubing, under Settings > Input.")];
}

/** Where a list or a group in Config.json starts and ends. Brackets inside a text don't count. */
function listSpot(text, key) {
  const at = text.match(new RegExp(`^( {2}|\\t)"${key}":[ \\t]*(?=[\\[{])`, "m"));
  if (!at) return null;
  const from = at.index + at[0].length;
  for (let i = from, depth = 0, quote = false; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\") i++; else if (c === '"') quote = false; } else if (c === '"') quote = true;
    else if (c === "[" || c === "{") depth++; else if ((c === "]" || c === "}") && !--depth) return [from, i + 1];
  }
  return null;
}
/** Never changed: then it isn't your choice, so it doesn't go to your other computers, and theirs may come here. */
const untouched = (kind, slots) => Object.keys(slots).join() === "Player1" && Object.entries(slots.Player1.keys).every(([k, v]) => pieceOf(kind === "pad" ? STANDARD_PAD : STANDARD_KEYS, k) === v);
async function readControls() {
  const text = await read("user", "Config.json"), at = listSpot(text, "input_config"), all = at && parse(text.slice(...at)), out = { pad: {}, keys: {}, odd: [] };
  for (const x of Array.isArray(all) ? all : []) {
    const kind = kindOf(x), slot = { keys: {}, own: [] };
    if (!kind) continue;
    const walk = (o, path) => { for (const [k, v] of Object.entries(o)) {
      const p = join(path, k).replace("/", ".");
      if (DEVICE.test(p)) continue;
      if (v && typeof v === "object") walk(v, p);
      else if (ONLY_SOME.test(v)) { slot.own.push(p); out.odd.push(`${p.split(".").pop().replace(/_/g, " ")} (${v})`); }
      else slot.keys[p] = v;
    } };
    walk(x, "");
    out[kind][x.player_index] ??= slot;
  }
  // With keyboard and controller together, your keys are in a profile.
  const profile = out.keys.Player1 ? null : toJson(await read("user", KEY_FILE));
  if (profile) out.keys.Player1 = { keys: Object.fromEntries(Object.keys(STANDARD_KEYS).flatMap((k) => Object.entries(profile[k] ?? {}).map(([n, v]) => [`${k}.${n}`, v]))), own: [] };
  return out;
}
async function writeControls(kind, change) {
  const text = await read("user", "Config.json"), at = listSpot(text, "input_config"), all = parse(text.slice(...at));
  for (const [n, { set }] of Object.entries(change)) {
    const x = all.find((y) => kindOf(y) === kind && y.player_index === n);
    if (!x) {
      const profile = kind === "keys" && n === "Player1" ? toJson(await read("user", KEY_FILE)) : null;
      if (profile) await call("fs.writeText", { root: "user", path: KEY_FILE, text: JSON.stringify(partsOf(set, profile), null, 2) });
      continue;
    }
    for (const [p, v] of Object.entries(set)) { const path = p.split("."), last = path.pop(), o = path.reduce((y, k) => y?.[k], x); if (o && typeof o[last] === typeof v) o[last] = v; }
  }
  const next = text.slice(0, at[0]) + JSON.stringify(all, null, 2).replace(/\n/g, "\n  ") + text.slice(at[1]);
  if (parse(next) === null) throw new Error("Ryubing's settings file has something in it that this module doesn't understand. Nothing was changed.");
  await call("fs.writeText", { root: "user", path: "Config.json", text: next });
}

// ------------------------------------------------------------------ other emulators

/** Yuzu writes "name=value", with "name\default=true" if you never changed it. */
function yuzuConfig(text) {
  const all = new Map(text.split(/\r?\n/).map((l) => l.match(/^([^=[;#]+)=(.*)$/)).filter(Boolean).map((m) => [m[1].trim(), m[2].trim()]));
  const dirs = [...all].filter(([k]) => /^Paths\\gamedirs\\\d+\\path$/.test(k)).map(([, v]) => v.replace(/^"|"$/g, "").replace(/\\\\/g, "\\")).filter((v) => /[\\/]/.test(v));
  return { dirs: once(dirs), get: (k) => (all.get(`${k}\\default`) === "true" ? undefined : all.get(k)) };
}

/** Mods in another emulator. Every mod is a folder with "romfs", "exefs" or "cheats" in it, the same as in Ryubing. */
async function oldMods(kind, root, base) {
  const out = [], tops = [...(kind === "yuzu" ? ["load"] : ["mods/contents"]), "sdcard/atmosphere/contents"];
  for (const top of tops) for (const g of await list(root, join(base, top))) {
    if (!g.dir || !/^0100[0-9a-f]{12}$/i.test(g.name)) continue;
    const dir = join(base, top, g.name), game = g.name.toLowerCase(), inside = (await list(root, dir)).filter((f) => f.dir).map((f) => f.name);
    // On an SD card a mod can be there without a folder of its own.
    const loose = inside.some((n) => /^(romfs|exefs|cheats)$/i.test(n));
    for (const [name, path] of loose ? [["Mod from SD card", dir]] : inside.map((n) => [n, `${dir}/${n}`])) {
      const is = await call("fs.size", { with: [{ root, path }] }).catch(() => null);
      if (is?.files && !out.some((m) => m.game === game && m.name === name)) out.push({ id: `${game}/${name}`, game, name, root, path, size: is.size ?? is.bytes ?? 0 });
    }
  }
  return out;
}

/** Looks for emulators in a folder and up to four levels deeper, but never through a whole drive. */
async function lookIn(root) {
  const found = [], todo = [["", 0]];
  for (let n = 0; todo.length && n < 600; n++) {
    const [base, deep] = todo.shift(), names = (await list(root, base)).filter((f) => f.dir).map((f) => f.name);
    const kind = names.includes("nand") ? "yuzu" : names.includes("bis") ? "ryujinx" : "";
    if (kind) found.push({ base, kind });
    else if (deep < 4) for (const f of names) if (!/^([.$]|windows$|program ?data$|system volume information$|node_modules$|steamapps$)/i.test(f)) todo.push([join(base, f), deep + 1]);
  }
  return found;
}
const idOfSource = (x) => `${x.root}|${x.base}`;

async function findSources() {
  const out = [], mine = JSON.stringify(await list("user", "bis/user/save"));
  const add = async (e, base) => {
    const saves = await (e.kind === "yuzu" ? yuzuSaves : ryujinxSaves)(e.root, base);
    let conf = "";
    if (e.kind === "yuzu") conf = (e.config && await read(e.config, "qt-config.ini")) || await read(e.root, join(base, "config/qt-config.ini"));
    const old = e.kind === "yuzu" ? yuzuConfig(conf) : null;
    const dirs = old ? old.dirs : getSetting(await read(e.root, join(base, "Config.json")), "game_dirs") ?? [];
    const mods = await oldMods(e.kind, e.root, base);
    for (const m of mods) m.here = (await list("user", `mods/contents/${m.game}/${m.name}`)).length > 0;
    if (!saves.length && !dirs.length && !conf && !mods.length) return;
    if (e.kind === "ryujinx") await titlesOf(e.root, base);
    const users = [...new Set(saves.map((x) => x.user).filter((u) => u !== NOBODY))].map((id) => ({ id, n: saves.filter((x) => x.user === id && x.files).length })).sort((a, b) => b.n - a.n);
    const last = e.kind === "ryujinx" ? await lastUser(e.root, base) : "";
    out.push({ ...e, base, saves: saves.filter((x) => x.files), users, user: users.find((u) => u.id === last)?.id ?? users[0]?.id ?? "", dirs, old, mods });
  };
  for (const e of EMULATORS) {
    // Ryubing can also use Ryujinx's old folder itself. Then there's nothing to bring over.
    if (e.kind === "ryujinx" && mine !== "[]" && JSON.stringify(await list(e.root, "bis/user/save")) === mine) continue;
    await add(e, "");
  }
  // Folders you pointed to, for portable ones or another drive. The emulator may be a few folders deeper.
  const conf = await read("user", "Config.json");
  for (const root of ["other", "other2"]) for (const { base, kind } of await lookIn(root)) {
    // Ryubing's own folder can be in there too.
    if (kind === "ryujinx" && (mine !== "[]" ? JSON.stringify(await list(root, join(base, "bis/user/save"))) === mine : conf && await read(root, join(base, "Config.json")) === conf)) continue;
    const name = kind === "ryujinx" ? "Ryujinx" : ["Yuzu", "Suyu", "Sudachi", "Citron", "Eden"].find((n) => base.toLowerCase().includes(n.toLowerCase())) ?? "Yuzu or similar";
    await add({ root, name, where: base || "The folder you chose", kind }, base);
  }
  s.sources = out;
  s.source = out.find((x) => s.source && idOfSource(x) === idOfSource(s.source)) ?? null;
  s.config = await read("user", "Config.json");
}

const isEmpty = () => ![...s.saves.values()].some((x) => x.files);
/** Only what's on this list comes along. So no keys, no firmware and no caches. The list of saves goes last. */
const WHOLE = ["bis/user/save", "bis/user/saveMeta", "mods/exefs_patches", "mods/nro_patches", "profiles", "system/Profiles.json", "Config.json", "bis/system/save"];
async function takeAll(e) {
  if (!isEmpty()) throw new Error("Ryubing already has saves here. Bring them over one by one.");
  const has = (path) => call("fs.size", { with: [{ root: e.root, path: join(e.base, path) }] }).then((x) => x.files > 0, () => false);
  for (const path of WHOLE) if (await has(path)) await copy({ root: e.root, path: join(e.base, path) }, path);
  // One by one, so mods that you brought over from somewhere else stay.
  for (const m of e.mods) if (!m.here) await copy({ root: m.root, path: m.path }, `mods/contents/${m.game}/${m.name}`, true, m.name);
  for (const g of await list(e.root, join(e.base, "games"))) { const p = `games/${g.name}/gui`; if (g.dir && await has(p)) await copy({ root: e.root, path: join(e.base, p) }, p); }
  delete s.local.swap; await saveLocal(); // the settings are those of the other one now
  await loadHome(); await findSources();
  s.note = `Ryubing now continues where ${e.name} stopped. Nothing was removed there.`;
}

async function bring(x) {
  const to = s.saves.get(x.key);
  if (!to) throw new Error(`Start ${nameOf(x.key)} once first.`);
  await putSave({ root: x.root, path: x.path }, to);
  await loadHome(); await findSources();
  s.note = `The save of ${nameOf(x.key)} is in Ryubing now. The one that it replaced is kept in OpenClient's save-backups.`;
}
/** Ryubing makes a place for the save when the game starts. We finish it when you close the game. */
async function later(x, now) {
  s.local.want[x.key] = { root: x.root, path: x.path, time: x.time };
  await saveLocal();
  if (!now) { await settle(); s.note = `After you start ${nameOf(x.key)} for the first time, its save goes in by itself.`; return; }
  const g = s.games.find((y) => y.id === idOf(x.key) && y.here);
  await start(g);
  s.note = g ? "Close the game as soon as you see its first screen. Then your save goes in." : `Start ${nameOf(x.key)} in Ryubing, and close it as soon as you see its first screen. Then your save goes in.`;
}

// ------------------------------------------------------------------ all settings of Ryubing
//
// The same groups, names and choices as in Ryubing's own window. They're lines in Config.json. [key, title, choices, more]
// Choices: ONOFF, a list of [value, title], or a check for something that you type.

/** What Ryubing writes the first time it starts. With this, your folders and controller are ready before that. */
const FIRST = { version: 73, enable_file_log: true, backend_threading: "Auto", res_scale: 1, res_scale_custom: 1, max_anisotropy: -1, aspect_ratio: "Fixed16x9", anti_aliasing: "None", scaling_filter: "Bilinear", scaling_filter_level: 80, graphics_shaders_dump_path: "",
  logging_enable_debug: false, logging_enable_stub: true, logging_enable_info: true, logging_enable_warn: true, logging_enable_error: true, logging_enable_trace: false, logging_enable_guest: true, logging_enable_fs_access_log: false, logging_enable_net_log: false, logging_enable_avalonia: false, logging_filtered_classes: [], logging_graphics_debug_level: "None",
  system_language: "AmericanEnglish", system_region: "USA", system_time_zone: "UTC", system_time_offset: 0, match_system_time: false, use_input_global_config: false, docked_mode: true, enable_discord_integration: true, check_updates_on_start: false, update_checker_type: "PromptAtStartup", focus_lost_action_type: "DoNothing", show_confirm_exit: true, ignore_applet: false, skip_user_profiles: false, remember_window_state: true, show_title_bar: true, enable_hardware_acceleration: true, hide_cursor: 1,
  enable_vsync: false, vsync_mode: 0, enable_custom_vsync_interval: false, custom_vsync_interval: 120, enable_shader_cache: true, enable_texture_recompression: false, enable_macro_hle: true, enable_color_space_passthrough: false, enable_ptc: true, enable_low_power_ptc: false, tick_scalar: 200, enable_internet_access: false, enable_fs_integrity_checks: true, fs_global_access_log_mode: 0, audio_backend: "SDL3", audio_volume: 1, memory_manager_mode: "HostMappedUnsafe", dram_size: 0, ignore_missing_services: false,
  gui_columns: { fav_column: true, icon_column: true, app_column: true, dev_column: true, version_column: true, ldn_info_column: false, time_played_column: true, last_played_column: true, file_ext_column: true, file_size_column: true, path_column: true }, column_sort: { sort_column_id: 0, sort_ascending: false }, game_dirs: [], autoload_dirs: [], shown_file_types: { nsp: true, pfs0: true, xci: true, nca: true, nro: true, nso: true },
  window_startup: { window_size_width: 1280, window_size_height: 760, window_position_x: 0, window_position_y: 0, window_maximized: false }, language_code: "en_US", base_style: "Dark", game_list_view_mode: 0, show_names: true, grid_size: 2, application_sort: 0, is_ascending_order: true, start_fullscreen: false, start_no_ui: false, show_console: true, enable_keyboard: false, enable_mouse: false, disable_input_when_out_of_focus: false,
  hotkeys: { toggle_vsync_mode: "F1", screenshot: "F8", show_ui: "F4", pause: "F5", toggle_mute: "F2", res_scale_up: "Unbound", res_scale_down: "Unbound", volume_up: "Unbound", volume_down: "Unbound", custom_vsync_interval_increment: "Unbound", custom_vsync_interval_decrement: "Unbound", turbo_mode: "Unbound", turbo_mode_while_held: false },
  input_config: [], player_input_assignments: [], allow_duplicate_device_assignment: false, rainbow_speed: 1, graphics_backend: "Vulkan", preferred_gpu: "", multiplayer_mode: 0, multiplayer_lan_interface_id: "0", multiplayer_disable_p2p: false, multiplayer_ldn_passphrase: "", ldn_server: "", use_hypervisor: true, gclow_latency: false, enable_gdb_stub: false, gdb_stub_port: 55555, debugger_suspend_on_start: false, show_dirty_hacks: false, dirty_hacks: [], pause_emulation_while_scanning_amiibo: true };

/** A computer where Ryubing never started. OpenClient updates Ryubing, so it doesn't have to ask you about that itself. */
async function firstConfig() {
  if (!s.info.installed || s.info.running || (await list("user", "")).some((f) => f.name === "Config.json")) return;
  const config = { ...FIRST, show_title_bar: s.info.os !== "windows", update_checker_type: "Off", docked_mode: !isDeck(), input_config: [keyboardOne(STANDARD_KEYS)] };
  await call("fs.writeText", { root: "user", path: "Config.json", text: JSON.stringify(config, null, 2) });
}

const ONOFF = "onoff";
const range = (min, max, whole = true) => (t) => { const n = Number(t.trim().replace(",", ".")); if (!t.trim() || !(n >= min && n <= max) || (whole && !Number.isInteger(n))) throw new Error(`Type a number from ${min} to ${max}.`); return n; };
const NAMED = (l) => l.map((x) => (Array.isArray(x) ? x : [x, x]));
const KEYBOARD = ["Unbound", ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`), ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", ...Array.from({ length: 10 }, (_, i) => `Number${i}`), "Space", "Enter", "Escape", "Tab", "BackSpace", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "Up", "Down", "Left", "Right", "Minus", "Plus", "Comma", "Period", "Slash", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", ...Array.from({ length: 10 }, (_, i) => `Keypad${i}`), "KeypadAdd", "KeypadSubtract"]
  .map((k) => [k, k === "Unbound" ? "Not used" : k.replace(/([a-z])([A-Z0-9])/g, "$1 $2")]);
const zones = () => { let l = []; try { l = Intl.supportedValuesOf("timeZone"); } catch { /* an old web view */ } return NAMED(["UTC", ...l.filter((z) => z !== "UTC")]); };
const LANGUAGE_NAMES = [["Japanese"], ["AmericanEnglish", "American English"], ["BritishEnglish", "British English"], ["French"], ["CanadianFrench", "Canadian French"], ["German"], ["Italian"], ["Spanish"], ["LatinAmericanSpanish", "Latin American Spanish"], ["Dutch"], ["Portuguese"], ["BrazilianPortuguese", "Brazilian Portuguese"], ["Russian"], ["Korean"], ["Chinese"], ["Taiwanese"], ["SimplifiedChinese", "Simplified Chinese"], ["TraditionalChinese", "Traditional Chinese"], ["Polish"], ["Thai"]].map(([a, b]) => [a, b ?? a]);

const PAGES = {
  system: ["System", [
    ["system_region", "Region", NAMED(["Japan", "USA", "Europe", "Australia", "China", "Korea", "Taiwan"])], ["system_language", "Language of games", LANGUAGE_NAMES], ["system_time_zone", "Time zone", zones], ["match_system_time", "Use the time of this computer", ONOFF],
    ["vsync_mode", "VSync: how fast the game runs", [[0, "Switch (60 Hz)"], [1, "Unbounded"], [2, "Custom refresh rate"]]], ["custom_vsync_interval", "Custom refresh rate in Hz (6 to 240)", range(6, 240), { when: (c) => c.vsync_mode === 2 }],
    ["enable_fs_integrity_checks", "Check game files for damage", ONOFF],
    "These can make games unstable:", ["dram_size", "Memory of the Switch", [[0, "4 GB"], [1, "6 GB"], [2, "8 GB"], [3, "12 GB"]]], ["ignore_missing_services", "Ignore missing services", ONOFF], ["ignore_applet", "Ignore the controller screen", ONOFF], ["skip_user_profiles", "Skip the question which user you are", ONOFF]]],
  graphics: ["Graphics", [
    ["res_scale", "Resolution", [[1, "Native (720p/1080p)"], [2, "2x (1440p/2160p)"], [3, "3x (2160p/3240p)"], [4, "4x (2880p/4320p), not recommended"], [-1, "Custom, not recommended"]]], ["res_scale_custom", "Custom resolution, times native", range(0.1, 100, false), { when: (c) => c.res_scale === -1 }],
    ["aspect_ratio", "Shape of the picture", [["Fixed4x3", "4:3"], ["Fixed16x9", "16:9"], ["Fixed16x10", "16:10"], ["Fixed21x9", "21:9"], ["Fixed32x9", "32:9"], ["Stretched", "Stretch to fit the window"]]],
    ["anti_aliasing", "Smooth edges (anti-aliasing)", [["None"], ["Fxaa", "FXAA"], ["SmaaLow", "SMAA low"], ["SmaaMedium", "SMAA medium"], ["SmaaHigh", "SMAA high"], ["SmaaUltra", "SMAA ultra"]].map(([a, b]) => [a, b ?? a])],
    ["scaling_filter", "Scaling filter", [["Bilinear", "Bilinear"], ["Nearest", "Nearest"], ["Fsr", "FSR 1.0"], ["Area", "Area"]]], ["scaling_filter_level", "Sharpness of FSR (0 to 100)", range(0, 100), { when: (c) => c.scaling_filter === "Fsr" }],
    ["max_anisotropy", "Anisotropic filtering: sharper ground far away", [[-1, "Auto"], [2, "2x"], [4, "4x"], [8, "8x"], [16, "16x"]]],
    ["graphics_backend", "Graphics backend", [["Vulkan", "Vulkan"], ["OpenGl", "OpenGL"]]], ["backend_threading", "Backend on several processor cores", NAMED(["Auto", "Off", "On"])],
    ["enable_shader_cache", "Shader cache (less stutter)", ONOFF], ["enable_texture_recompression", "Compress textures (less video memory)", ONOFF], ["enable_macro_hle", "Macro HLE (faster)", ONOFF], ["enable_color_space_passthrough", "Color space passthrough", ONOFF],
    ["graphics_shaders_dump_path", "Folder for shader dumps, for developers", (t) => t.trim()], "Which graphics card it uses can only be chosen in Ryubing itself, because it knows the names."]],
  cpu: ["Processor", [
    ["enable_ptc", "PPTC cache (games start faster)", ONOFF], ["enable_low_power_ptc", "PPTC with less power", ONOFF], ["memory_manager_mode", "Memory", [["SoftwarePageTable", "Software (slow, most accurate)"], ["HostMapped", "Host (fast)"], ["HostMappedUnsafe", "Host unchecked (fastest)"]]],
    ["use_hypervisor", "Use the hypervisor", ONOFF, { os: "macos" }], ["gclow_latency", "Cleaning up memory: shorter pauses", ONOFF], ["tick_scalar", "Turbo mode speed in % (50 to 1000)", range(50, 1000)], "Turbo mode needs a key. Choose that under Hotkeys."]],
  audio: ["Sound", [["audio_volume", "Volume", Array.from({ length: 21 }, (_, i) => [i / 20, `${i * 5}%`])], ["audio_backend", "Audio backend", [["SDL3", "SDL3"], ["OpenAl", "OpenAL"], ["SoundIo", "SoundIO"], ["AudioToolbox", "Apple Audio (Mac only)"], ["Dummy", "No sound"]]]]],
  window: ["Window", [
    ["start_fullscreen", "Start games in full screen", ONOFF], ["start_no_ui", "Hide Ryubing's menus in a game", ONOFF], ["show_confirm_exit", "Ask before closing a game", ONOFF], ["remember_window_state", "Remember the size and place of the window", ONOFF], ["show_title_bar", "Classic look", ONOFF],
    ["focus_lost_action_type", "When you go to another window", [["DoNothing", "Do nothing"], ["BlockInput", "Block input"], ["MuteAudio", "Mute"], ["BlockInputAndMuteAudio", "Block input and mute"], ["PauseEmulation", "Pause the game"]]],
    ["hide_cursor", "Hide the mouse pointer", [[0, "Never"], [1, "When you don't move it"], [2, "Always"]]], ["base_style", "Colours", NAMED(["Auto", "Light", "Dark"])], ["enable_discord_integration", "Show in Discord what you play", ONOFF],
    ["update_checker_type", "Look for new versions of Ryubing", [["Off", "Off, OpenClient does that"], ["PromptAtStartup", "Ask at the start"], ["CheckInBackground", "In the background"]]], "From Big Picture and Gaming Mode, games always start in full screen."]],
  input: ["Input", [
    ["docked_mode", "Docked, like on a TV. Off = handheld", ONOFF], ["enable_keyboard", "Direct keyboard access, for typing in games", ONOFF], ["enable_mouse", "Direct mouse access", ONOFF], "Keyboard and controller together: see the Controls tab. What each button does, you choose in Ryubing itself."]],
  hotkeys: ["Hotkeys", [
    ...[["toggle_vsync_mode", "Change VSync"], ["screenshot", "Screenshot"], ["show_ui", "Show the menus"], ["pause", "Pause"], ["toggle_mute", "Mute"], ["res_scale_up", "Higher resolution"], ["res_scale_down", "Lower resolution"], ["volume_up", "Volume up"], ["volume_down", "Volume down"], ["custom_vsync_interval_increment", "Custom refresh rate up"], ["custom_vsync_interval_decrement", "Custom refresh rate down"], ["turbo_mode", "Turbo mode"]].map(([k, t]) => [`hotkeys.${k}`, t, KEYBOARD]),
    ["hotkeys.turbo_mode_while_held", "Turbo only while you hold the key", ONOFF]]],
  network: ["Network", [
    ["multiplayer_mode", "Playing together", [[0, "Off"], [1, "RyuLDN (online)"], [2, "ldn_mitm (with real Switches nearby)"]]], ["multiplayer_disable_p2p", "Don't host games from this computer", ONOFF],
    ["multiplayer_ldn_passphrase", "Password for RyuLDN, like Ryujinx-1a2b3c4d. Empty = public", (t) => { const x = t.trim(); if (x && !/^Ryujinx-[0-9a-f]{8}$/.test(x)) throw new Error("It has to look like Ryujinx-1a2b3c4d: 8 letters a to f or numbers at the end."); return x; }],
    ["enable_internet_access", "Games may use the internet and LAN", ONOFF], "Which network connection it uses can only be chosen in Ryubing itself."]],
  logging: ["Log", [
    ["enable_file_log", "Write a log file", ONOFF], ["logging_enable_stub", "Stub", ONOFF], ["logging_enable_info", "Info", ONOFF], ["logging_enable_warn", "Warnings", ONOFF], ["logging_enable_error", "Errors", ONOFF], ["logging_enable_guest", "From the game", ONOFF],
    "For developers. These make it slower:", ["logging_enable_trace", "Trace", ONOFF], ["logging_enable_fs_access_log", "File access", ONOFF], ["logging_enable_net_log", "Network", ONOFF], ["logging_enable_debug", "Debug", ONOFF], ["logging_enable_avalonia", "Windows and menus", ONOFF],
    ["fs_global_access_log_mode", "File access log mode", NAMED([0, 1, 2, 3])], ["logging_graphics_debug_level", "Graphics log level", NAMED(["None", "Error", "Slowdowns", "All"])]]],
  debug: ["Debug", ["Only for developers. These make it slower.", ["enable_gdb_stub", "GDB stub", ONOFF], ["gdb_stub_port", "Port of the GDB stub (1024 to 65535)", range(1024, 65535)], ["debugger_suspend_on_start", "Wait for the debugger at the start", ONOFF]]],
};
const ALL = Object.values(PAGES).flatMap(([, rows]) => rows.filter(Array.isArray));
const pieceOf = (o, key) => key.split(".").reduce((x, k) => x?.[k], o);

function settingsTab() {
  const page = PAGES[s.page] ? s.page : "system", c = Object.fromEntries([...new Set(ALL.map(([k]) => k.split(".")[0]))].map((k) => [k, getSetting(s.config, k)]));
  const blocks = [...status(), { type: "select", id: "setpage", label: "Settings of Ryubing", value: page, options: Object.entries(PAGES).map(([id, [title]]) => ({ id, title })) }];
  if (!s.config) return { id: "settings", title: "Ryubing settings", blocks: [...blocks.slice(0, -1), T("Install Ryubing first. After that, its settings are here.")] };
  if (s.info.os === "linux") blocks.push({ type: "toggle", id: "deck", label: "This is a Steam Deck", value: isDeck() });
  const rows = differs(s.config, wanted(""));
  if (rows.length && !s.info.running) blocks.push(T(`Advice for ${isDeck() ? "a Steam Deck" : "this computer"}: ${rows.map((x) => `${x.title.toLowerCase()} ${nameOfValue(x.key, x.value)}`).join(", ")}. For one game, see Games > Details > Advice.`), B("suit", "Use this advice for all games"));
  if (s.info.running) blocks.push(T("Ryubing is open. Close it first, because it writes its own settings when it closes."));
  for (const row of PAGES[page][1]) {
    if (!Array.isArray(row)) { blocks.push(T(row)); continue; }
    const [key, label, kind, more = {}] = row, value = pieceOf(c, key), first = pieceOf(FIRST, key), id = `set:${key}`;
    // Not in this version of Ryubing, or it does nothing with your other choices.
    if (value === undefined || value === null || (more.os && more.os !== s.info.os) || (more.when && !more.when(c))) continue;
    if (kind === ONOFF) { blocks.push({ type: "toggle", id, label, value: value === true }); continue; }
    const list = kind === zones ? zones() : kind;
    if (Array.isArray(list)) {
      const options = list.map(([v, title]) => ({ id: String(v), title: `${title}${v === first ? " (standard)" : ""}` }));
      if (!list.some(([v]) => v === value)) options.unshift({ id: String(value), title: key === "audio_volume" ? `${Math.round(value * 100)}%` : String(value) });
      blocks.push({ type: "select", id, label, value: String(value), options });
    } else blocks.push({ type: "input", id, label, value: String(value) });
  }
  return { id: "settings", title: "Ryubing settings", blocks };
}
async function changeOption(key, value) {
  const row = ALL.find(([k]) => k === key);
  if (!row) return;
  const kind = row[2] === zones ? zones() : row[2], next = kind === ONOFF ? value === true : Array.isArray(kind) ? kind.find(([v]) => String(v) === value)?.[0] : kind(String(value));
  if (next === undefined) return;
  const [top, sub] = key.split(".");
  await setSetting(top, (old) => (sub ? { ...old, [sub]: next } : next));
  // In Ryubing these two belong together.
  if (key === "vsync_mode") await setSetting("enable_custom_vsync_interval", () => next === 2).catch(() => {});
  s.config = await read("user", "Config.json");
  s.note = `${row[1].replace(/ \(.*/, "")}: saved.`;
}

// ------------------------------------------------------------------ advice: what suits this game on this computer
//
// Three things, in the order of how often they are the cause. 1: does this computer have the same update, DLC and complete
// mods as your others? 2: what does Ryubing's own list say about the game? 3: settings that differ from what is known to work.
// Ryubing's makers say that the standard settings with Vulkan are the best for almost everyone, so that's where we start.
// https://docs.ryujinx.app/guides/setup-guide

/** Ryubing's own list of games (docs/compatibility.csv, MIT licence, copied on 25 December 2026). First letter: how far it
 *  gets. The others: known problems. After that the games, without the 0100 in front and the 000 at the end. */
const KNOWN_LIST = "b:10a00db72,2f4011a8e,33c0121dc,451012492,7f600b134,c07018ca6,f28018ca4,b6b012ff4,3d700dd8a,4c400cf96,f0401435e,f2c00f060,8c8012920,bdb01a0e6,c9800a454,a66003384,1e700eb28,01f0145a8,9ef00ddb4,9c8009026,aca017e4e800,e5600d446,ccd0073ea,21f004270,fe801185e,868013ffc,3bd00caae,61f01db7c800 bOg:05a00b312 bV:07d00d43a bVc:5cd012dc0 bVcg:0b20117b8 bacg:c56010fd8 bag:b8400a1c6 bc:f0901006c,72600d21c,8d8006a6a,388008758,39c0106c6,9e700db2e,ad10102b2,07400eb64,7600115ce,b7200dac6,387017100,3ed0099b0,38b01d2ca,d870102bc,11c00e636,c6200a0aa,fef00f0aa,9b7010b42,f5501ce12,eb10108ea,e0600bbc8,87800ee5a,b3300b4aa,6c500a29c,b4d00c76e,b9c012706,8c300b624,c9a00952a,19401051c,59c002ac2,153006300,cd5011a02,72b00bdde,40000db98,165003504,cab006f54,d210177c6,d9f013102,04500de50,30b00c316,1fa01451c,b5800c0e4,e7f00ffb8,88100dd42,27300a660,fbd013ab6,844004cb6,616009082,888011cb2,72500d52e,01400e474,48f007ade,6c8014dda,96000eeba,33600ade6,057011e50 bcd:fe701475a bcg:20500bd86,f79012600,a62002042,09e001d90,1ae005166 bd:ba9014a02,0cb00d094,cfa00cc74,ef901e552,4200189f4,732009cae,d2f00d5c0,f8600e21e,e4f010d92,2b000d97e,b87017d94,3a8018e60 bdg:f60017d4e,854015868 bg:99b00e898,6d800a988,01300d14a,f6d01060e,f52013a66,e4200d84e,77001526e,492011a8a,efc00efb2,15600efb6,38b015560,8e10130f8,b360068b2,e24011d1e,06501a8d8,e0200b980,74b00ed32,8ca00fae8,9c200d60e,ce1004e72,e3100450e,19500db1e,ae800c9c6 bs:71e00875a i:969005e98,f38011cfe,c56012c96,cd801ce5e,fd1014726,ccb01b1a0,a24011f52,ed000d390,f7800a434,b8700bd14,95a004040,fa5010788,959010466,ae00096ea,9a200be42,3ab012f00,46600b76a,19a01e2f2,e21011446,87c009246,8e2013fb4,37501f864,e0601c632,37a0170d2,f45006a00,d5400bd90,0fd00d5cc,a2300db78,cf600ff7a,4f401bebe,0e6015350,de000c2e4,b620139d8,9c901acee,509005af2,81b01777c,20700a5e0,b6e012ebe,89a0197e4,09800203e,453019aa8 iA:48701995e iAIMg:f2c0115b6 iAIdg:4ad014bf0 iAIg:51f0207b2 iAMg:8f6008c5e,7ef00011e iAOVcg:4a4010fea iAVcg:74f013262 iAVds:fd8022daa iAVs:49900f546,99c022b96 iAcdgs:2b00111a2 iAd:e95004038,f3400332c iAg:a3501946e,e0b019974,a3d008c5c iIcg:6a800016e iIgs:ecd018ebe iMV:3e601e324 iMcg:6f8002326,9060193c4 iMcs:6d0017f7a iMg:acd0163d0,6fe013472,965017338,1920156c2,6bb00c6f0 iOV:73c01af34,9e40095ee iOVcg:61501904e iOVg:c3200e7e6,0b70122a2,53e002ea2,44500cf8e,12101468c,9d200952e,03f00cc98,07b010fcc,626011656 iOdg:e81007a06 iOg:f46011b50,8330134da,fdb00aa80,bd500ba94,24601bb16,563010e0c,c0000ceea iV:55801134e,41c00d086 iVcg:755017ee0 iVg:2c2011828,bde008218,c9a00ece6,57d00ece4,69c01ab82,45300516e,64b0242be,6e001823c,40701b948,cc80140f8,cdc00d8d6 iVgs:8f2005154 iVs:f0400e850 ia:e9f00b882,10b008a36,3ef00d3b4,7f8010c66,f6a00a684,aa80194b0,b9b00c6a4 iac:9cc00e224,42c011736,829018568,1c400482c iag:5b10132b2,a7a015e4c,d0400d27a,93d00ac38,bc0018138,71f00d65a iags:bbf011394 ias:f9600e746 ic:582012b90,4510110c4,84500c7dc,fe0010886,82a01538e,650010dd4,4ba017cd6,69b00eac8,089010a92,699012f82,5a001489a,58900f52e,b0400ebc4,da201ebf8,27400cdc6,dbc00bd5a,54e01d878,4f000b716,67b017588,f6d00b8f2,073011382,38200e088,ae001256e,ece00c0c4,7e90116ce,3c000d84c,ac601dca8,fd901000c,f4d00d8be,5d2011ea8,a8e016236,52a00b5d2,d2c013288,b6d016ee6,02c00c270,3de00c95e,d71004694,11300f74c,a0f00da68,4e10142fe,545016d5e,49f013656,1ab0141a8,b9201406a,cdc00c40a,de70085e8,6b5012b32,382011002,187003a36,03f003a34,210019428,da400e07e,51d00e3a4,b3c014bda,0e8009e1c,9fb016286,5ea01c0fc,1e40136fe,65301a2e0,75101ef84,bf9012ac6,ff60051e2,e4701355c,1950137d8,6bd018b54,c3300d8c4,0ac011588,93f00e818,2d7010a54,31200e044,caf00b744,b130119d0,454012e32,76b0101a0,2d60188de,307011c44,936018eb4,f4401940a icd:1010121de,8db008c2c,abf008968 icds:001019f6e icg:cb9018f5a,bf8012a30,6dc010326,b6801137e,6a30124ca,34d00f330,1c8016b4e,73000fe18,92501eb2c,0e2012f6e,90f012916,2ec014bca,ea6014bb8,7c6012cc8,57d006492,1cb0106f8,b7c00933a,f43008c44,be501382a,9bf00e7d2,0a10041ea,5c500d690,95b00dbc8,d0b00fb74 icgs:5c10136ca,62a0178a8,b04011742 ics:1d900d9ac,9510001ca,838002aea,b8e016f76 id:abc013136,44b00e70a,4d501113c,83a018262,1f5006df6,7e900dfb6,53401147c,ef0015a9a,50400bd38,8d100d43e,1e50141bc ig:4d1007926,dc000a472,749009844,c5f012e3e,21d00d53e,39301b7e0,cd40104de,04d00a9c0,9a800f0c8,f5400ab6c,ac501122a,19500e642,1a900d312,45d009efc,d4a00b284,8ec006be2,d5800deca,44700deb0,81500ea1e,23201421e,e48013a34,f7e01308c,a3b011ede,cf5010fec,02801a3fa,6b0014590,7e700d17e,9970122e4,8e500aff6,65700ee06,b4700bfc6,8d1001512,bae0077e4,6b000a666,34301a556,cac011c3a,2de00c250,a1200ca3c,06800e13a,d9c012900,2e700c366,c4d00d16a,65a01158e,b8200eca6,3370136ea,f9f00c696,6bc00c27a,7c600d778,5c2013b00,22d00d4f0,b41013c82,f7e00dfc8,4ab00a260,71800ba98,d4600d0e4,69500dd86,9e701356a,726014352,27400bd24,a5a00dbb0,5ee013888,c4d00b608,9d901bc56,0f400c1a4,b6600fe06,566009238,78d000f88,08900705c,217014266,b7e0102e4,58b00f3c0,08900bc5a,5de00d05c,68300e08e,7a4008486,4f3011f92,7be0160d6,95e01581c,8d900b984,f7b002340,ffa0093e8,0a001171a,216014472,bc300cb48,ff100fb68,71f0143ea,7cf013152,edc01990e,6bd00f8c0,55a0161f4,1c700873e,14c0100c6,91300ffa0,3ff010312,c3c012718,182014022,65a014024,822012d76,6ff014152,66c018e50,57300b0dc,f2100061e800,5f400e644,f3500c70c,75600ae96,4d300c5ae,f3a00f4ca,c57019ba2,52300f612,26000f662800,739018020,ce301678e800,c8000f146,3a90133a6,500012ab4,b18001d8e,5fe01291a,8ad013a86800,d36011ad4,da7017c9e,317013770,c9c00e25c,bde00862a,4800197f0,eef00cbc0,2d4007ae0,ebe00d5b0,55200e87e,d4900e82c,3da010e8a,913019170,93100da04,3030161dc,e2d0128e6,6560184e6,0f5013820,40401d564,d940063a0,7e700dbf6,872012b34,760002048,c20012a54,b69012ec6,9fa01ff6c,c4b0034b2,9ab0034e0,0ee017182,853015e86,7c600eb42,2a000c478,bb500ee3c,29f00c876,8dd013200,6c70102ea,97f010fe6,b8900efa6,ad9012510,360016800,5ca01580e,d680194b2,f4c009322,03c0099ee,000011d90,18e011d92,1f5010dfa,abd01785c,d1c01c194,8e100e416,54f01266c,c1801b914,b60010432,a4e017372,f1100e606,a8d003bae,492012378,10b00dda2,fbd00f5f6,5ee0036ec,ec7009348,14d01216e,0ea00b23c,6ee00380c,1e40041be,afe012ba2,c3a013840,371013b3e,8310154c4,c610154ca,20f014dbe,45800ed1e,0244016bae00,e8c019b36,2820036a8,68200e96e,4e900edda,4ac0081dc,17b012afc,b5000e05c,95c00f9de,08600d1ac,8f701c074,0540139f6,bd400dc52,ba0018500,9fb0172f4,bb500eaca,fa10115f8,5eb00ea10,b2300b932,bde012928,2d3007962,36b0034e4,331005e8e,d61012270,c6800d770,5df00dc26,28c003fd6,08a0128c4,40600c5ce,cd500ddae,69100b7f0,b7c01169c,eba01548e,6050114d4,2dd00af9e,c38004dcc,6350148da,31b00db34,aad011592,2da013484,f3d0122c2,b080184bc,b0101265c,2ba00c7ce,29300e5c4,1c2010d08,a8700bc2a,6f6002840,dd300cf3a,74800741a,02401ae94,a73016576,cc00102b4,4e900b082,94600dc86,f78002040,145011008,00400f582,85500d5f6,e49013190,64400b138,ff7010e7e,84d00a134,ba200c378,27d011c9c,5a100b314,9040091e0,9cd012cc0,cc9015360,6000040c2,21300f69e,86700ef16,afa01750c igs:05e00e2bc,62f00cae2,39501405e,2ad0126ae,6b9013672,3d301357a,416004c00,b1a00d8ce,e1f013674,92b00c4f0,42d00d900,dca0064a6,876015d74,0b2011352,75d00dd04,f2800d46e,e4f00ae14,393013a10,e0300eb04,1a0011798 is:98800c4b0,3fc01670c,5f20116a0,dc000983a,39600e7ac,3a1010e3c,64800f66a,22c016dc8,dbe00c554,1a100c0e8,96900a4d2,35d0121ec,5a600be60,28200e132,618010d76,4e800f03c,f7e00c70e,5270118d6,f2200c984,a9600edf8,0320060ac,2ba00d662,17600b180,f930136b6,7b0014300,d94012fe8,f3c00c400,bb000a3aa,64f00c212,1c1009892,6fe0096ac,5a400db52,37d00d568,45200d3a4,fbd00b91e,e8600c504 m:b0c013912,54c00d842,88100c35e,87300445a,d470106dc,e66010ade,18900dd00,69100db08,24600c794,c1101ee5a,d8e00c874,0fa010340,47f01aa10,5b7008c52800,59700d4a0,e6b0115fc,277011f1a,49d00c8b0,c8b012dea,e24004510,85a00c5e8,8cf00ba38,e9000c42c,7c0003aec,4b001058c,32400e700 mV:f0b0081da ma:2d4012222 mac:034012606,5c60086be,de200c0da mc:dfc003398,a2900afa4,a050038f2,ba8001dc6,8fd004db6,8a9001dc2,eb2001dcc,b42001db4,9d4001dc4,7c50132c8,21700bc56,e9e00b052,4a200bb48,422001dda,7b000c834,d9d00ee8c,eaf00e32e,45f00bf64,68600ad16,c1401cedc,f2600d710,60700efba,01600d1e8,12800ebae,aa801258c,419013a8a,1d200bcc4,ac600eb4c,7fc012fd4,a8200c372,e4200fa82,954014718,50a011344,22801242c,7da0140e8,f3a00fb78,95c00f354,5da003e6e,628004bce,1e9003502,a9e00d97a,2ea00abba,1e500ea16,563005b70,d06003056,08c01e742,15f008c54,7ef013ca0,ae700f184,03f00c5c0,2df00f76c,aa00128ba,8da012ec0,10d011e1c,05500e81e,39100dacc,14900865a,38400c2fe mcg:4a600ec0a,88500d5ee,39000b68e,ba5012e54,24400c516,cd900fb24 mcs:29d00e740 md:24c0067c4,8fc00c5bc,7bd00ae70,582010ae0,cd3010ae2,36c00d0d6,f2300a5da,7af011732,a4a015ff0 mg:48100d51a,99a011a46,b46017500,13700da4a,20500c8c8,c9100b06a n:2620102c6,61300df48,faf009562,961011be6,25400aece,ece00d13e,d4300a4ca,bee017fc0,e2e01c32e,c51003b46,d2d0190a4,0c4015030,c52011460,0bc01801a,d7f01e49c,bfc01d976,81900f9e2,0bb01cb8a,1ba01ebfc na:ea1018a2e nacg:423009358 nc:b1a010014,3c2010c78,184011b32,b80010c48,e6300aa3a,d560102c8,40800ba8a,b1600e9ae,35b01706e,041013360,f3b00cf32,71c00cba4,a2b00bd88,bb900b5b4,08e010012,6b7014156,67600f1a0,3ad0123a2,763015c2e,f8d0129f4,4990132ac,31b00c48c,c2700aeb8,d58012fc2,c0a004c2c,a280121f6,37500f282,d3a00409e,7fc00206e,a01006e00,f0300b7be,ed100ba3a,94500c216,c3f000bd8,a9f01776a,d8700b712,1ff00b544,859013ce6,554023408,34d02340e,ff201568e,069000078,729012d18,81d0100f0,2ff008c24,936011556,07700cfa2,394011c30,3b90136da,346017304,7db010d2c,7af012e16,5e5013862,5f3006afe,ce700f62a,192010f5a,b5b0113ce,89600fb72,d4300ebf8,563011b4a,560010e3e,27f0128ea,eb2012e36,64801a01c ncg:bca016636 nd:e4c00de30,4fd00d66a,6f900bf8e,4a400c320,3ab01062c,79c017f5e,f3200e7ca,b49016ff0 ng:55e00ca68 p:99f00ef3e,9a500e3da,1e500f7fc,0e50134a4,325012c12,5d400e5c8,3db011ae8,d87012a14,0320000cc,d82015774,51e012302,7f600d1b8,a840047c2,c54015002,7e600eee6,b94013d28,5ca0099aa,829010f4a,d1000b18c,7bb00fc8a,75601150a,148012550,96500ea94,7550131ee,e20012886,dac013d0a,56d00e234,fb5010d2e,3670066de,af400c4ce,10c013f2a,6da00707c,6890126e4,10100ff14,ecf008474,efe00e964,da900b67a,4b200df76,b0700e944,6b1011b9e,06a0042f0,0360107bc,b2c00682e,23500c2f0,db00117ba,96a00cc80,26b006802,6ce0134e6,56e00853a,9e1011ec4,5ef00cfda,8dd006c52,4890117b2,7dd011c4a,a3e010e56,97a00cc0a,efc010398,a5b010a66,c1300bbc6,3c400871e,fc000afc6,ac40038f4,b91008780,b4800afba,3fe00a2f6,d2400afb0,ee6002b48,eea00afb2,cb2001db8,5d700a2f8,0d10038e6,7920038f6,ebe002b3e,86300486e,9ce00afae,38f00afa0,2e70032e8,52a00a306,7e800afb6,3a5001dba,88500878c,5c9002b42,47f001dbc,49f00afe8,9b300872a,8d000877c,7d1004dba,55a00a300,a4d00a308,9dc001db6,6f0004fb4,170008728,583001dca,b97002b44,48200afc2,cfd00afde,ef100afe6,699008792,f7f00afa2,cef001dc0,2e700afc4,a9900cb5c,05501e68c,33401e68e,ff1004d56,54300d822,79b00b3f4,dbc0081a4,43c010aea,39a010da0,0d1011ef0,31c0122b0,ee1013e12,c0c0040e4,29700eb76,300012f2a,14b0130f2,c4e004406,21f00c1c0,72601233c,a0a0136e8,2b5012004,8c901266e,8e6006502,64500af72,01c011354,6710122ce,a0400dde0,e9b013d4a,087012810,0a8015390,875011d0c,18e012914,df8014056,6c40086ea,b1c00949a,db100bbce,87c011c4e,93600a60c,05400a45e,8e8012c02,89b00d09c,c1700fb34,6e8011c1e,c7600c7d6,05a00a4f4,c9e00f54c,e95011fdc,3dd00bfee,7f100de52,9e8012976,d74019a0e,53100b0ea,26e00febe,01e00f75a,d740110c0,0e000eef8,25d01221a,a2e00d0e0,c1500dbde,cbd012fb6,c1f00a9b8,83e010ae8,83e013188,0a800b998,53b0123dc,3e700fd66,4db00935a,c3d00d1d4,a8a00d27e,45201487c,4c200b0b4,1b7012214,02b00c534,89d00a3fa,3cc00d0be,41d00deb2,46500c8d2,50900e1c6,9ee0111cc,ae000aebc,01e00a5f6,f3500d05e,706005b6a,33f00b3fa,7a400b3f8,35500ca0e,65b009b3a,efe009424,a16010966,20d01ad24,98600cf06,a1900b5b8,62500eb84,2b300eb86,97600c322,e5a00fd38,55500ccd2,9e600d78c,0fd00df78,596011e20,016007154,fe1011400,fa100620c,47000e9aa,990011866,5b100c268,54500e6d4,51c003a08,8ca00d71c,20d01b890,ac10085ce,d0d00516a,71800ba74,c7d00e6a0,be80097fa,5dd00be08,83800dc70,a5700af32,14f001de2,bec00c7a2,426001de4,192009824,07a00980c,edc00e35a,bb1001dd6,f25001dd0,9e3001dde,496006ec8,9a4008a30,7d200d3fc,49400c7a8,0db00980a,08300c978,e7c001de0,f380105a4,755004608,0be001dd8,3000097fe,2f300d2c6,369001ddc,a6e00d3f8,0d200c7a4,1530097f8,81e001dd2,fba00e35c,60000bf7c,c2d00981e,7a4009834,08f00b054,8c900982e,69f008a38,348001de6,dfd016b7a,af300d2e8,29d006ed8,42200be0c,4ec00e634,21d00812a,1b000d8b6,50000d6c4,5a8010c7e,77000f620,e680149dc,4da012976,691013c46,69a010606,c5b0113a0,70a00a5f4,a5400ac86,9b500007c,7ab012102,6aa013086,cdd00da70,c2500cab6,c9f00aaee,27b00e40e,df200b24c,c5e00e540,57a00c1f6,7300020fa,e5f00643c,f0400351c,df401249c,88600c66e,e5600ee8e,b1400cd50,09900947a,1a5014220,add00c6fa,2d700b906,9a9012022,d1900ec80,05c00ee90,9bc00c6f6,b9400fa38,5fe00ec4e,ad30095a4,0d1006cec,34500641a,0f600b01e,aa800da42,6b700ea6a,b280106a0,64600f982,e100128ba,8fb011248,085012d64,b8c00cfce,23800d3f2,b7d01147e,da3011174,052004384,75400dec6,6af012fc8,c7d00de24,6fb00990e,4e90149aa,192003fa4,31d012ba4,9b901145c,2cd00a51c,f4100af16,fea014316,b3b00d81c,e98006f22,75000d092,4c70086ec,76b011ec8,730011bdc,8260138c4,438012ec8,10a00da48,bc400fb64,8d30128e0,13c010c5c,425009fb2,79300e976,6d300ffa6,d3000aec2,3350102e2,fb000eb96,4860080a0,38600b27e,5f3012748,3f00163ce,747011890,cc2001c6c,dbb00caee,d2800eb40,c4d0093ea,a7500df64,deb00d5a8,44e00d97c,59c00e39c,48300d5c2,194010422,76f0049a2,7960049a0,2fa00de72,95c00406c,20700de04,24200e97e800,c0e014a4e,9c300bb4c,2d20129fc,18f007786,558010b26,d1300c1ea,6e1004404,9cd00e3aa,74500bbc4,56500cad8,b8f00daca,62400e69c,5ff00af36,62b00a874,a42011b28,77e00f30e,57700ff7c,87d008d64,53b0117f8,1b700b278,e62012d3c,0ad012d3a,a0800ea9c,26e0141c8,dd1014ab8,49000b69e,4be00a682,43a012a32,a0a00e660,32000ea2c,6b400c178,68e013450,c4400cb7c,5950022ec,df0011a6a,6cc01182c,698009c6e,302010338,225000fee,5aa00d676,25b002e92,e53013e1c,ee800c93e,b61008208,21a00de54,c2700c252,91700ea2a,89d011310,743013d56,f3500a20c,e1c00db6c,c6a01ad56,55900fada,ee5011db6,e060102aa,4b800af5a,4680124e6,25a00df2a,e510143ec,0eb01023e,c1000706c,73b010f6e,721013510,93700ecec,317014b7c,7900080b6,a1f012948,7a200f452,54500f564,2e6013ed8,81a00ee62,69f0135c4,96f00ff22,07400ff24,92c013fb8,76f00ebe4,81100fe08,e1200dc1a,18300d006,b7200e02e,ca400b6d0,e87017d0e,0f5003068,81501371e,68f00f444,60200a4be,c1b00e1ca,48a021c40,0aa013a5e,3d50100f4,26800bb06,0b1010d8e,11000ea7a,703011258,0bf00be40,60a00b53c,edd0068a6,a5800f6ac,1e60085e6,f19011226,0d500d08a,b2700e90e,10900f7b4,f1b010a90,0d200ac0c,51a00e99e,3dd00d658,5780106e8,78c00db40,dbf01000a,66f00c76a,30d012ff6,a9101418c,177005c8a,8c2019598,5c00117a8,60400d21c,4b500ab88,45500b212,ece00b210,a6500b176,04701504a,13a00e750,46000ee40,593008bdc,e4600b166,1e0013208,94e00b52e,f6400a77e,9bf0072d4,2c400b6b6,48800d95c,da70115e6,dd6014870,88c0092fe,5f5011ac4,810012a1a,085003a2a,66f01a0e0,3c100445c,f5500fa0e,da2011f18,97c00ab66,76000c86e,a2f006fbe,8be00e968,e86010220,bf00112c0,04400b28a,b7d0022ee,6db004566,78700b2cc,2b30028f6,957016b90,de200c350,a5900472e,e3c00a118,713010e7a,f6c00a016,2e500e3ee,7d000ad8a,c1a00ac3e,46f012a04,0ba0132ea,39a008e76,39700ba7e,8fa00d686,d8800b87c,5e501284e,a3a00cc7e,7b501372c,5ed0107f4,45e0142a4,8c100c572,df9013ad4,47700d540,85a00821a,5790110f0,34e005c9c,86100cdca,02400f408,cf800c810,66200e1e6,178009648,83e00f40e,e3b00f412,2a600d7fc,b77012266,30800bc36,ca100c0ba,39b011312,a7000bd28,e2f0128b4,e400129ec,15801308e,971011224,43700c9b0,7ef00399c,a5600fac0,a330022c2,dca00da7e,7d701298a,58800e90a,b82010b6c,1e400fd58,df9010206,5350126e0,c5a0115c4,16400b1fe,67c00a776,3dd00f94a,0e301107a,c1e012a42,73401175e,d1b006744,07900fce2,46600bd0e,bf200cd74,27100bd16,bf7006bca,c66007e96,5ba00f486,f9900d8c8,b0e010cf8,a19011eee,5640080b0,4bc0166cc,4f800c4da,9db00de12,25200fc54,0f0007d92,3d90058fc,b1e00aa56,059012bae,0cc01c108,cea007d08,972008234,6fa012fe0,82e00f1ce,40d011d04,a5c00d162,54501075c,d4a0118ea,ce5014026,c1300de74,c1f0141aa,63100b2c2,b6400ca56,bd2009a1c,bfc002b4e,dfb00d808,efa013e7c,417007f78,0330105be,59c00bed4,15800f93c,83a00bf6c,bff00d5ae,1fa0034e2,8f1008da6,f2300d4ba,e1400ba96,33500b7b6,440012ffa,ba500b660,fcf00f6cc,d0a009310,34e00a114,8e900471e,646009fbe,4c500bd40,9cc00c97c,a5000f7aa,95a011a14,bac011928,ebe00f22e,15600d814,0d60126b6,12b011ab2,aec013dda,85900337e,a51013550,9120119b4,34f00bfc8,27700fd2e,2cc0062b8,8b10132a2,26800fa88,c3e00d68e,0a700f956,8bb00f824,cde0136e6,39300bdb2,67900b9c4,23800d64a,ab600acb4,99d00d1a4,84600f51c,309016e7a,e29013818,c3501094e,161011458,be800e6d8,00401313a,bc501355a,c9100fae2,23600c704,ed700469a,8bb011ed6,30600e65a,9c0009842,2d400b0f6,07500f27c,31b00cf66,2f000e8f2,e8000d5b8,7cf00d5ba,7b600d5bc,3c900eff6,9ea00a320,3f601025e,44000cbca,afc00e06a,1b300b9be,f73011456,d98005e8c,4de011076,f00014254,b6d00da6e,2e4011924,27e0158a6,a8a013da4,4cb01378a,918014b02,20700e2a2,510004d2c,c81004780,4b100af18,68c00f324,5700031ae,307011d80,a2f00eefc,9740120fe,75b004dd2,1770115c8,77b0100da,5ee00bc78,07200ac0e,e470067a8,751007ada,88b010dd2,c1f0051b6,d4f00dd02,5ed00cd70,73700e412,f7300bd8e,b1500e9f2,1ad00e49a,a5d00c7c0,fc000ee10,93d00c726,1b80099f6,a250097f0,99b00a2dc,89700150e,42000a986,cd3000bdc,62200efb4,a77018ea0,e2e0152e4,6c300e9f0,32c00ac58,27100c544,da0006f50,8b20129f2,0aa0093dc,d24013466,ed200b6fc,236011b4c,58c00a916,52000a574,652012f58,5bc012c66,7ef00cb88,68d0141f2,926013600,34300f0e2,e79009a94,be801360e,ec30140b6,b6e00a420,d7e012f2e,7dd00dfde,e9a00cb30,37400c7da,b9e012992,298014030,9b7006c88,dfc00e472,6e50042ea,a2e00bb0c,dce00b756,e3500bd84,ecf01800c,1f20100b8,e0a0110f4,54601d54c,abe00db4e,2550129f0,cc0010a46,4cc00b352,3ad013bd2,20a01209c,b5b00ef38,a6700af10,128003a24,41a00fec6,71b012940,17b0102a8,a8e0090b0,9d60076f6,262009626,0fa0149b6,e95010058,0e8010a98,21201296a,23e013244,92901203a,b0f011a84,4f9012fd8,18f01e0a0,cb900b498,72c010002,dcf0093ec,80600b53e,6a800fa22,f2d00c7de,dd30110cc,a82013976,fa800a1f4,efe00a3c2,e3d0103ce,73f0189b6,8a6009758,cf900fa3e,d670126f6,33f0126f4,60200fc44,17c012726,767008502,944003820,22700e7d6,c9e00fd62,ecd00c806,0e400ed98,86b00bb50,eb600e914,d04004176,e99019b3a,beb015604,dae019110,51400b17a,f6200b7d4,5ac0068f6,e4300cb3e,03b00d3a2,aa3009738,7510040e8,6980127f0,47e010b3e,c7d00e730,d02014048,118009c68,95600aa36,c3a00bb76,c8200e942,0ea014150,6f000b056,aa201415c,a5b00bdc6,8b900dc0a,68f00aa78,ce4010aac,1ba00ae4e,f4e013aae,f15003e64,a12011cc8,55d009f78,25c014798,434003c58,bb1009e50,ac300919a,ba9012b36,deb00ace2,69800d292,807008868,e7300aad4,c7e0134be,b6200d8d2,4eb00e43a,56100e43c,83800e43e,f7901118c,3b200e440,0a0004c50,c53004c52,b54012798,307004b4c,9fb002b2e,d1700acfc,df9005e7a,40700e8fc,f5d00cd58,39c00e2ce,eda00bbbe,fc300f4a4,56000ba1c,f3900d0f0,97f0099b4,69400b6be,59e00b93c,8ea00405c,ca500756c,8a100a028,d2501001a,0ac010024,4200099f2,f1a00a5dc,ac40108d8,0490067ae,5b1006988,82b00ee50,eb800b614,03f00bd48,92a00c4b6,f200178f4,c4e018a24,7e6019872,861012474,b5300b49a,38a007aa4,8d800ae4a,02f00cc20,a8f00b3d0,e7b00bf24,ea501033c,0ec00af98,a6b00d4ec,70000ed9e,3c300b274,275011e54,48600b14e,24700901a,047013378,c62011050,12f017576,af700bcd2,0fa00a4e4,61e00e8be,25500c098,65e003fd8,72900aff0,0f000d9f0,52a00942a,9d000af3a,1a4008192,14901144c,d7e0110b2,00300c79c,58f010296,6f30129f8,b5b00e77c,eeb005acc,63200c588,57500e744,94c00e180,4b301108c,29b018432,08a00f632,d6200f2ba,3830092b8,d95012c0a,45f00bfc2,2c400e526,c50007070,6ba013990,6dd00cc96,5cb009e20,b6f01227c,eb501130e,eb8011b0c,08d00ccec,8ef013a7c,0c800fadc,c1800a9b6,e6300f854,32600c8ce,f3d00b032,cfa0111c8,d82009024,126006ef0,13800f0a4,779004172,6fb00ebe0,eec00aa6e,7c2002b3c,b0500fe4e,f610122f6,b8000b190,f2a005c98,0c7003fe8,e8d007e16,3ff009e60,4d10020f2,38100d436,be600d07a,74e0099fa,54a013e0c,bd800dfa6,68d00ae68,cbb0070ee,dfe00f002,da7013792,31200981c,197008b52,dc800a602,b7900b024,78e012d80,09f011f90,1e200f2f8,538012496,459009a2a,e1700c31c,9d7011b02,5250123b8,d970123ba,2330123bc,caf013ae6,eb500d92e,7e100456c,bae00b470,89900c9fa,5dc00d80c,6f80082e4,3c6008940,bcb00ae98,61000d318,6d4003bce,8c800e654,2c8018554,7e100efa8,e0d00c336,3b9007e86,3620068ea,973011358,d55011d60,0c90117fa,bb600c096,d0500ad30,16b010fde,e29001298,9e6014f18,23f008204,e2600dbaa,ea900fb2c,efe00e1dc,67400ea5c,d12008ee4,59100d928,b9c012b66,e4300c278,0938017e5c00,a4600e27a,87d0084a8,faa00b168,bea00e63a,77d01094c,d2b00bc54,c2700e338,7ac00e012,f3d008436,4b100a5cc,f7300ed2c,633007d48,13c00e930,342009e16,71b00c904,86d011eb8,9ea00b714,017007980,d0e00e51e,cae00eb02,f6800910a,701001d92,0ca004dca,e1a00af40,eba004726,68000cac0,c460040ea,61f010c3a,a8b00f0b4,61400ed90,849000bda,1860140b0,429006a06,4e5007e92,53700a25a,be9007e7e,bc60099fe,6550129c6,1ac00ed72,9f20086a0,40900af46,7bc00e55a,79501025c,0f400435a,737003190,a760129a0,a2101107c,02a00cd68,1d3003fde,2bd00f626,39c001296,1cb00efd6,f1401161e,f200049c8,d2d009028,ec7012d34,99700d750,31b0145b8,41501005e,0f700dece,1d0003b96,c5b00fade,95c016c14,ad300b786,945012168,59801b736,4db003e6a,e5700cd56,63e0104be,f06013710,77900440a,a2600fca0,65200d192,f5600d194,68700c70a,4070022f0,deb00f12a,cd5008d9e,5f4010af0,02d00edd0,6e400ae2a,e4900d266,a5a00af26,7ce00c960,7090104ec,6e4003832,69b002cde,80d002cc6,d230069cc,8120128c2,8b60117ec,c7600f654,183010f12,3d601014a,d87009954,69800d2b4,ce100a826,bce000598,ddb00db38,ac600cf0a,2c301033e,830008426,35a0044e8,d5f00ec52,bdc00a664,a9801180e,85300314e,7fd00db20,d7000c2c6,29600d56a,38b00f142,d7c01115e,8d400a584,4b100bda2,a8200b15c,327005c94,da200a09a,f680116a2,fb400d832,11b00910c,f2900b3e2,14a00c5e0,89000f0e8,e6b00ffba,b1300783e,8d80148c8,515014a94,5ef003ff2,bd9004ab6,ef50132be,91201605a,227010460,91d01a57e,6b601380e,7e3006dda,0c900a136,79d00c8ae,a6800de70,24b00e1d6,d51006aac,5f8010d98,04400b22a,d3f008746,01a00a1f6,1e500401c,5d200c9aa,464009294,16c011aaa,ec8004762,46600cca4,35a00df62,60400add2,894011f62,830004fb6,f2b0123ae,e5d00f4ae,38000f644,58500b3e0,22d0089ae,bab00e8c0,e7200b272,5e000d3d8,afe00e882,da700879c,9e100bdd6,055007b86,4eb00dace,1730144da,bf5006a7c,9c100390e,2e900cd6e,79901c898,2db007a96,ecc00ef3c,a73006e74,a7700b46c,85500130a,70d009fec,1c100e772,6f600ffc8,e7500bf84,a8e00caa0,31a0135ca,3ab00983c,8c300648e,c960041dc,4360045c8,41f0128ae,06300affe,fd101186c,dc301186a,08501186e,b3a0135d6,5b6008132,30a006f6e,87700d07c,ede012b58,fad00e65e,32f01096c,943010310,a3f009142,79a00d9e8,e7000e826,fe0014200,2fc00412c,97100edd6,e6d00e81c,dd700d95e,0fb00aa90,0690085be,ba000fc9c,16c009374,a0c00e0de,64200f7d8,5ed010642,133014510,156014c6a,bdd010ac8,54600ac74,77b0038b2,018013124,52b00b194,ff00042ee,f3100eb44,f0b00f68e,ec2011a80,f2400d434,24a009428,5e7013476,61e00eb1e,4a200e722,8e500bf62,32c011356,99a0145e8,1c100d80e,d9900f220,a78017bd6,5a700cc3c,93d00cb22,361009b1a,e98002f6e,8e800d1fe,1b2012d5e,b99019412,d9e01dbb0,9a700a538,44600fdf0,60700ac50,113008262,cc7009196,4b100a1c4,a8c011f26,1c9007614,e8b012fbc,ec000ce24,c4f005eb4,e4600d31a,7580124c0,228012682,b0c0086b0,38e016264,734016266,842008ec4,25c00d410,fc700f942,06f011220,82b00e8b8,ea100df92,12301932a,f68019636,79c012896,62f011e7c,273008fbc,f900046c4,e5000d3ca,9a500d4a8,e8f00f6be,2de00e5d0,93801237c,a1200f20c,c1e0135e0,ad701344c,0e2003fa0,60d00ae36,4b7009f00,976008fbe,f5700c9a8,6c100ec08,6bd001e06,3ef007aba,b7500f756,3560119a6,fb700de1a,39200ec66,69200eb80,fae010864,cfa0138c8,e3601495c,59200cc40,f65011e52,b8500d570,2cc00bc4c,fbd00ed24,4c500b8e0,7430037f6,5ff013dc2,6f7001d10,5fc01000e,742007266,f8100b982,97800ea20,e9900ed74,770008dd8,93a01305c,42501329e,c3800049c,88400366e,51b0131f0,4de00dd44,39f00ef70,c2e00b494,e3d014abc,45c00f274,40e00f642,4230123e0,776003f0c,32800d740,2ed00b01c,3f200d0f2,361007268,4b800d0e8,1fa00fbbc,2a900d6d6,9db00d6e0,c4c00e73e,d3300f110,dca011262,5ef00b4bc,73e008e6e,a8400471a,211005e94,38b00b9ae,8e200c5c2,35901046c,700006ef6,46400f310,f6000eaa8,7b6006092,c3e00acaa,4be004a86,e6b00dea4,161009e5c,2c6012334,f6f0118b8,31200b94c,0d700be88,e4701373e,86b00c784,e7700c284,28f00abae,42a00fbf0,e25008e68,158011a08,f71011a0a,6c301199c,0d5005974,a6f00ac70,02f001220,daa00aee6,6bb00800a,84d00cf5e,715007354,103011894,02900294a,f5a008126,bbc00e4f8,29b0118e8,23500b0ba,8390136fc,65f00f55a,b4900ad3e,12900c782,45000e418,6ed00bc76,5f000b784,ebb00d2f4,06d0128b4,bab01113a,75e0047f8,32000eac6,743008694,1a201331e,8b0010160,ba0004f38,39801093a,4c200100e,f4300bf2c,17700b6c2,ea80032ea,b9500e886,5a5011a44,271004570,edd00d530,0ec010bf4,10701afb2,d6200933c,58800f860,a95012668,f3a0095a6,921006a04,d8500a692,5f4009112,6e700b702,42300c4f6,aa0008736,d03003f0e,e2f014f46,696014f4a,2af014f4c,88e003a76,81d00a480,03c00b868,746010e4c,d870045b6,37200c72a,20901088a,9b400acba,f0400f202,71400f204,9f3011004,f7d00a1bc,542012884,16e011efa,4840086fe,8ae019614,cb800b07e,4d500d9be,daf00d0e2,343013248,5140089f6,02700c34c,03701002c,49f00ec30,2e6014fc4,74600cc7a,7d7001d0e,6cb010840,96b00a08e,84300c816,5e700abb8,6f5013202,3cd00e8bc,3b900ae12,30b00b2f6,276009872,6ab00bd82,ce2007a86,c3d00923a,99000ba48,f9d00c186,a8b00e14a,1d600e51a,5de00ca34,6db00d970,14e017b14,a5f011800,bd3006a02,76600fd64,774009cf6,8fe00e2f6,574002af4,eea00e3ea,463013246,57c00d374,37900c814,416008a12,cf4011b2a,74000be8e,6cf00cfa4,4a200be82,49c0075f0,f9a012892,61d00db74,05800f46e,e5900f49a,6aa00ee44,6af013a9e,d5d00c6be,5a700a166,6ee013100,a0d013464,c850130fe,b450130fc,9b900401e,6fd0080b2,f28011892,d7f00ec64,8ea00e816,647012f62,8a700f7ee,5f000cc18,bc2004ff4,24c001224,f0d004cae,83700b730,06e00dfae,c6a00e94a,4ae0108e0,6ad00b82c,7fb010dc8,63400b2ec,7fc00a040,b8e00359e,22801217e,27d00f63c,31f006e76,1f201121e,cec003a4a,a56006cee,274004052,85700abc8,f95013772,72800cbe8,02100cdcc,28a0048a6,c510049e0,11700d1b2,89f00a3b4,5eb013fba,a0300fc3e,62b01525c,87701b092,44400eeae,ddd00c0ea,96f00e5b0,c31005a50,cb000a142,da400f624,8110036fe,77300a86c,12100e8dc,c9600a88e,79200d330,c250115dc,ac30133ec,25901432a,9b2016104,43b00e1ce,17600b532,d6200e130,7a500b0b2,da70186d4,db7003828,41100b148,2b20174ee,9240117a2,ea2013bcc,60a00f5e8,00e00e612,e4d00a690,4a900c352,ff8005eb2,7ea019cfc,f0a01f112,87000428e,e5b011f48,9440095fe,86f0064ce,eb6012fd2,72400e04a,5d100807a,a3500b4ec,eab00605c,96b01179a,5c5011086,7bb017812,50d00fe0c,437004170,5fc010eb2,0a4014596,e1e00cf1a,db200d3e4,7f00128cc,09300d278,7a3009184,24701dc2e,8fa01187a,7a0011878,07f00879e,29200ab1c,f4800f872,18300c83a,d1f0132f6,c3a017834,bbd00976c,2980140f6,bdb01150e,9f100bc52,9d400c4a8,7a200f2e2,d7400f2e4,ec100a790,d61010526,9ae00b788,6c10131f6,16400f07e,f1200f6d8,aae00cab4,38e011940,43100f0ea,476004a9e,23600aa34,48f0195e8,45101288a,f1400ba88,dcf00f13a,1de005012,67d011e68,af100ee76,e5400be64,b5a004302,5cc007616,fcb00bf40,61400e7d4,b4a0115ca,5bf00e4de,b8100c54a,00600cd54,c8b00d2be,bad013b6e,8fa00acec,3d00099ec,5cd013116,2ee00dc02,3c700d0de,bdd014232,47600bf72,9d9010b9e,42a00a9cc,e73010754,5ff002e2a,f03011616,a8a00e462,48600cc16,e64010baa,0f300f082,d9b00e22c,caa01084a,351013a06,069010592,75000c608,2290070e4,45400d73e,d8a00e880,326010b98,07c00e558,3aa00f5c4,7a800d520,fdf0083a6,5fd00f15a,f1900b144,2ad013c52,95900b436,1f100e8ae,8ee00b22c,7cc0130c6,3c400ad42,99a00bc1e,18100cd46,2a000cd48,643002136,95300212a,86e00bcb2,f17004156,0ed014a2c,32e00e6e2,27400f708,e2e00ea42,71d00f156,9d5009234,2c700c326,ac600d898,6ac00ee6e,88e00b816,2a6006aa4,65b00b0ec,e9c010ea8,6ba00e652,20c012f48,d1801a0f4,76d00e4ba,e8300a67a,42500faba,bd300f0ec,a7d008392,69c00401a,4e700dfe6,2e80168f4,b2100767c,8ac0115c6,53000b986,02f009a7a,68200c5be,618004096,39a0117c0,2a900ee8a,44a010bb8,0cc012d74,a1b00db36,513005af4,e88009a34,9fa010848,56500ad50,f3b010f56,1cc00416c,c7300c0ec,b7200fc96,4900113f8,e3900b598,76200ca16,579011b40,1f600829a,f3000fa58,afe00ddac,e2c00b414,5cd015986,6ec00f2cc,74f00de4a,adf00700e,d37009b8a,81c0191d8,71e0145f8,e21013908,12c0060f0,b8b012eca,a5200c2e0,a51013530,03a00d0b4,7f000eb36,b1400e8fe,bbf0122b4,d250083b4,cd301354e,14000c63c,adf0096f2,6c600e46e,f6800f48e,b6501a360,a4700bc98,f0000869c,c8300fa90,d6e008700,91000f72c,1c3012912,10a00a95e,e7100b198,55700cea8,e4a00d066,8c0016544,36f0182c4,c2400d68c,77100ca6e,28f010644,75d0101fa,394010844,a8900af04,1e600af08,d4d00ac62,5a300c9f6,5f600cb0e,0d200c614,c3e00b700,54400d2e6,1e700ac60,f7300b24e,9840046bc,d1800d902,e0c00adac,9e500d29c,a5d012dac,b2c00e4da,d6f016676,157004512,d5500da94,73400b696,00000eef0,ad700cbbe,37a01f96c,2a800c064,820013612,b10002904,b4900e008,06c00cc10,430013120,efd00a4fa,eb901040a,6a200936c,ada012370,b250009b9600,4f50085f2,0320110c2,9eb004cb0,b1000ac3a,0750084b2,3b0012dc2,63b012dc6,9050133b4,9a5009a9e,4ee0104f6,c2f00a568,b2e00f13e,0e800fcb4,7430122d0,cce00ddb6,1180021fa,57d0021e8,3dd00bf0e,1de0076a4,a7900b936,44500c182,7fc00b674,f1400b0d6,a32010618,45500dfe2,16d00a964,6fe010438,f10012002,b8800f858,e9201410e,134011e32,a8501b66e,b2f008bd8,1a900f862,8e700f952,6c000dc8a,d67006f14,46b00de62,d1100bf9c,d7b011654,83100b5ca,6fe005b6e,4f0010a02,ddb004f30,c5700434c,41c01014e,a0a00d1aa,48d000bfc,ccc0002e6,21a00abee,ea400bf44,3ad00deae,224004004,26300ba4a,f4500aa4e,112003b8a,2aa00c974,207007eb2,9790186fe,c0f0020e8,75a00ba14,8e20047dc,704000b3a,4ab00aef8,27f00ad6c,8da00cbba,be200c34a,11a00a9a8,590009c38,a290048b0,9ee00e91e,e5400bf94,31d00a604,40e0116b8,1270012b6,9aa000faa,88801c150,f2100f0b2,b9f00c162,707011722,47b010260,10a009830,d9b0041ce,34800fb60,28d0045ce,0dc007e90,7ed00c032,e6a009a26,20500e7a6,8b000a5ae,f18010ba0,61f013a0e,e74007eac,710013aba,92a0102ae,76d0122a8,23e008702,d1b00b6fa,fae00e19a,5e101122e,0ac00f5ec,9d60080b4,42700e3fc,3bc0000a0,97c01336a,c6100d75e,de9005170,e04009bd4,52100d1b4,5d701264a,77b00e046,085012a0e,e1d01eb2e,09300d31c,fcd0102ec,ebf00e702,60d00f658,d7000ae6a,6da00deac,153014544,2100137ba,e65002bb8,2cc003fe6,98e010fda,1bb00ac26,00700a572,b61009c60,8010118cc,ae100dafa,4dd00c87a,9320084a4,ca9002322,f6d00d83e,1c6014772,42800b880,cb400e9bc,2de01043e,5a700c954,775004794,ae0006474,e24006fa8,77b014518,70d00f640,74400f6a8,40d00bcf4,d5d00daf2,17301007e,ed400eec2,0a6013f86,dd600dd48,d7e011c64,024008310,12400d202,ec9010258,38a00e6c6,ff5005b76,720008ed2,681011b56,af000b4ae,e6400bce8,14c011146,5cd00a2a2,3d50126a4,a130109b2,4e500db9e,bfe014476,f7000464a,51a00d716,7ad00013e,d9b00db5e,65f004e5e,e5e00c464,23100b19a,56800b534,15700d5dc,196009998,3fb00c5a8,00d00f81a,3e300fcae,9b90006dc,28600ebda,4f8006a78,bdd00ec5c,31f019294,b2a00e1e0,6d000d2a0,4d600ac14,8d300c50c,284007d6c,1f90122b2,6c900cc60,ca400e300,26800e304,4cf00a60e,39700d200,a9300a4ae,fb400f54e,00500db50,35b00b3f0,630010252,1a500e8b4,75701153a,c01012654,29a00aeb0,5ab01119c,ddd0085a4,d6d00ec2c,1b600d1d6,0d70049be,4bb00421e,cbe004e6c,07300c482,d8400daf0,9e700f448,15b00bb00,0f20083a8,bd700f5f0,7c7006aee,2c000b552,bca0135a0,dd6012644,40a00ea26,f0c011a68,408007078,2c0008e52,12800ee3e,e06012bb4,4df007564,2d4011208,f43011e5a,92b0091d0,84b00b36e,5cf01e784,fdb0154e4,21100df22,b2600a398,d7a005dfc,2970080aa,092006814,950012f66,e46006708,70c00fb56,43700eb68,fbc007eae,5c8005f34,6f701507a,671016432,4e500a15c,ec000d39a,8ed0087a4,137010152,3b400a00a,35c00a4bc,45a00e038,79a0112be,89600e66a,21c000b6a,a5a00b2aa,62500bfc0,2a2004530,8d700ab14,1b40086e2,66800e9f8,33100691a,4170113d4,0f20102ac,0850037c0,51800e922,3de00918e,32b015d66,4a9006b84,ca100489c,1b700ba7c,c2e0129a6,b5900dfb2,ba5013e52,3e5002320,cdc00789e,98800a1e4,07700d4ac,30700cbbc,b13007a6a,36e00fb20,07b012514,3b300e4aa,4ad00e094,5a80113d2,88401495e,8940086e0,b0b00b318,a9d00b31a,ae5003ee6,15d003ee4,e1f003ee8,52c00b184,6bc00b188,9ab00b186,20500bd98,449011506,ac800d022,b1900f0b6,5420101da,9b101044c,d3c010de8,a4400be74,735004898,a5000d590,7a700a87c,52b003a38,8a000a404,bab00a116,dc300ac78,f1b00b456,33300ac1a,5e9016bde,496004194,4c500aaf6,0cf0084bc,1fb00e386,50101127c,cd300880e,e6a00b960,58a00bf1c,eb100d17c,79400bee0,33100ee12,f89003bc8,1ff00bee8,28d00ba1a,41c00a68c,07f00af56,858010dc4,aa400a238,ef200da60,40d00b7ce,9b300d76a,47300eba6,ea100f516,64e00ecbc,bcf00e970,d0500b0a6,56e00b4f4,99100b6ac,29200b6aa,60f00aa70,95f010568,8b200fc6c,c1500b82e,e6200d56e,75900cd1c,768010970,ce400e34e,9bd003b36,066004d68,4c100a04c,c7c00f77c,ac500eee8,e910103b4,b6d00c2de,74500699a,4c500b698,f770045ca,f7c010af6,df900fc52,61a00ae64,5d0011a40,605008268,36700f83e,a4a00b2e8,b5200bb7c,f3400a432,3e500f962,a9400c9c2,e2e00cb14,d400100f8,9ea00e2b8,90400d366,75400ddb8,beb010f2a,a64010d48,512010728,10f004022,e9d00d6c2,f7b00595c,a1c00359c,f6200f77e,49e00ba34,9ff00a160,bca00843a,09f004e66,5e500e528,be500bea2,a8d010bfa,102010bfc,96d010bfe,4c4010c00,d520119d6,0bd0119de,7db00a226,11600c946,6eb004b0e,d7800e9e0,3e800a102,64e00a932,dec00a934,d9000a930,fbe0113cc,d06018dca,e6300d448,f2100aa5c,cb50107ba,e75004766,99900cab2,752011628,afe00452e,d1a01d7ba,04b0130c8,b1f0090f2,047009742,73a00c4b2,d5b00d6da,8af01ad22,40d01222c,992010bf8,79000b56c,48901295c,9d000fae0,45200a1c2,6b601117e,9c000415a,7330027ee,6a300ba2c,592005164,2d900c5e4,76f011f54,9b700d0b8,fc301a878,8f3013e4e,80b00ad66,8f80049c6,7820096fc,7d1013512,69401adb8,b1400d92a,ab2010b4c,a3e011cb0,5aa00372a,e5d00cc0c,01300cc4a,b410138c0,82400bcc6,b110109f8,54f014016,1b10068ec,a2500eb92,24200e00a,29b00cc3e,a6700d66e,9e2003fe2,89700f30c,5c600ac68,e0e00b108,20c00ffb6,0bd00ce64,7c500d650,30f00ca1e,45c0109f2,fe200af48,ad300e4fa,9cd003a0a,379013a62,57b00712c,5880063aa,37900cb1c,d010113a8,78d0175ee,b1a0066dc,a7900e79c,4d8007368,b1e0100a4,afa011068,bfb00d1f4,c7c00ae6c,e29010a4a,78800825e,b27010436,f8a00853c,d67013910,56901285a,4fa01391a,35a00d4e6,49500de56,b6b013b8a,54900f51a,0f0002bb6,c6000eea8,e5600d7b2,31201307a,2ff00f460,45b018ec2,e0400e320,db300a026,32700eac4,e8500ad58,39a00bc64,b79011f06,d7f010b94,35600ec94,31b00a4e8,dfc00405e,fdb0092b4,0c000c966,17500e7e0,15a00af1e,c7800ca06,cfc00a1d8,48800b638,59900ba3c,d6800ceac,35b012f28,12a017f18800,2fc00c6d0,bd4011ffe,522007aaa,c7600e77e,37a00f5e2,a6300150c,f5d00c812,288012966,83e011bc8,9d500a194,72000bd32,1e300b038,48900cf64,8e9007064,00301025a,37500c4de,6f100eb16,87800dcea,dc0012e48,c5d00edb8,33700418a,3b401148e,81700edf4,df100b97c,ff500e34a,28600ba16,64200c324,928005bd2,5b5009364,48501f73e,6fb00db02,85500b29a,725019978,634008266,86c00af7c,02d00632e,f47016f26,12f00b6f2,cc600abb2,534009ff2,be50042f6,f110029c8,22f00da66,bba00b23e,3a400c3da800,e390124d8,f90010882,7f200b0c0,22400be5a,37d00dbdc,b56011502,fc900963e,92400a678,e7900c4c0,5f200f7c2,8dd0114ae,aac00e692,a6a00894c,d7b013dd0,69c0123d8,c7300eee4,6cf00da8c,cfe003a64,1740116ec,0e5800d32c00,cd300a1ba,1ee00a6b0,65500b218,47f012be2,e8c00f506 pA:cf801776c,152000022,ca901aa9c,7820196a6,15100b514,ca502552a,75100e8ec pAIM:000000010 pAIO:b3f000be2 pAM:a6301214e pAO:c2500fc20 pAV:3d100e9c6 pI:8cf01baac pIM:75000ecbe pM:801011c3e,3d200baa2 pMV:a280187bc pO:c6800b934,14e00db56,8cb01e52e,ce500d226,535014d76,30d005ae6,501006494,9df015776,a6e01201c,7a601318c pOV:eb100ab42 pOs:67300059a pV:9d100ea28,e4700e040,75d00e8ba,2f1005f3c,ad1010cce,eae010560,c4c0132f8,5d700e742,51c0134f8,ead007e98,535012974,1b70080f0,3b200b372,93a0135d6,4eb0119ac,218011e7e,1ae00c1b2,1a500ad6a,8d4007a1e,dc70174e0,ace00dab6,0d100dcf8,30a00da3a,18400c24e,b16009c10,62800d39c,eda00d866,429011144,e12013c1a,dec00b2bc,e1d00fbde,98400e39e,4e90028a2 pa:1a800d6bc,a9b009678,1cc00fa1a,38d011f08,39f010e14,a3900c3e2,063005c86,79e01a1e0,45d01273a,c5500e7ae,c850134a0,f3100da46 pas:64b00b95c pg:5ab015994,bc800eda2,58000a576 pgs:fb500631e,a9800e9b4 ps:a5d01174c,4d100c510,b28003440,c990102a0,1b400d334,d4c00ee0c,63000c3ce,3c300aaae,99801870e,ce800b94a,011005d92,551001d88,35e00c1ae,bf400af38,07401287e,61d00fd26,b4700c57e,a42004718,6bb00e8fa,0b900d8b0,2320137cc,bf600bf26,09300aa6c,92e00e7f4,0bf00b6bc,68f012880,aae01e39c,ea001069e,38d00ec88,2f0011dd4,a2c01320e,f9800edfa,69a01506e,bbc00cb9a,20400bdd2,04900d772,d30010c42,31f002b66,8c600395a,bf1003b9a,9ad008c4c,a9800a1b6,77b00bdd8,c5700ece0,735010f58,09b00d33c,de600beee,acb004006,51f00ac5e,40f00aa9a,bd100ffbe,78d00e8f4,b76011daa,cc80013d6,3c3013300,b0e0086f6,b1300ff08,9c400e93e,b5e011920,38900dfe0,c9f009f7a,bf401af9c";
const REACH = { p: "Playable: it runs well for others.", i: "It runs, but with known problems.", m: "It only gets to the menus.", b: "It starts, but doesn't get past the title.", n: "It doesn't start yet." };
const PROBLEMS = { g: "wrong or missing graphics", c: "crashes", d: "freezes", s: "slow", a: "sound", V: "problems with Vulkan", O: "problems with OpenGL", A: "extra graphics problems on AMD, the brand in a Steam Deck", I: "extra graphics problems on Intel", M: "extra problems on a Mac" };
let listedGames = null;
function listed(id) {
  listedGames ??= new Map(KNOWN_LIST.split(" ").flatMap((x) => { const [code, ids] = x.split(":"); return ids.split(",").map((i) => [`0100${i}${i.length === 9 ? "000" : ""}`, code]); }));
  return listedGames.get(id) ?? "";
}
/** Things that we know about one game, with where we know it from. */
const HINTS = {
  ...Object.fromEntries(["0100a3d008c5c000", "01008f6008c5e000"].map((id) => [id, { mod: /compass/i, text: "Compass 2.1.1.1 is made for game version 4.0.0. It needs a new save, unless your save is already from Compass 2.1.0.0. (Compass's page on Nexus Mods)" }])),
};

/** The Deck's own screen. On a TV we can't see it, so we remember it. */
function isDeck() {
  if (s.info.os !== "linux") return false;
  const [a, b] = [screen.width, screen.height].map((x) => Math.round(x * (globalThis.devicePixelRatio || 1))).sort((x, y) => x - y);
  return s.local.deck ?? (a === 800 && b === 1280);
}
const deviceName = (d) => (d.deck ? "Steam Deck" : d.os === "windows" ? "Windows computer" : d.os === "macos" ? "Mac" : "Linux computer");

/** [key, what we call it, the value that is known to work, why] */
function wanted(id) {
  const c = listed(id), deck = isDeck(), std = (k, title, why) => [k, title, FIRST[k], why ?? "Standard in Ryubing"];
  return [
    c.includes("V") && !c.includes("O") && s.info.os === "windows" ? ["graphics_backend", "Graphics backend", "OpenGl", "Ryubing's list says that this game has problems with Vulkan. On an NVIDIA card OpenGL can help. On AMD or Intel, stay with Vulkan"] : std("graphics_backend", "Graphics backend", "Ryubing's makers advise Vulkan, and always on AMD and Intel"),
    std("enable_shader_cache", "Shader cache", "Without it, the game stutters every time"), std("enable_ptc", "PPTC cache", "Without it, the game starts slowly every time"), std("enable_macro_hle", "Macro HLE"),
    ...(s.info.os === "macos" ? [] : [std("memory_manager_mode", "Memory", "The fastest, and standard")]), std("dram_size", "Memory of the Switch", "More can make games unstable. It's only for very big mods"),
    std("vsync_mode", "VSync", "Many games run too fast or go wrong at another speed"), std("ignore_missing_services", "Ignore missing services", "This can hide a problem, and cause new ones"),
    ...(deck ? [["docked_mode", "Docked", false, "Handheld games are made for 720p, and the Deck's screen is 800p. Docked asks much more of it"], ["res_scale", "Resolution", 1, "More pixels than the Deck's screen can show only make it slower"], ["anti_aliasing", "Smooth edges", "None", "Costs speed, and you hardly see it on a small screen"]] : []),
  ];
}
const nameOfValue = (key, v) => { const kind = ALL.find(([k]) => k === key)?.[2]; return v === true ? "on" : v === false ? "off" : (Array.isArray(kind) && kind.find(([x]) => x === v)?.[1]) || String(v); };
const gameFile = (id) => `games/${id}/Config.json`;
/** Only what is different now. */
const differs = (text, want) => (text ? want.map(([key, title, value, why]) => ({ key, title, value, why, now: getSetting(text, key) })).filter((x) => x.now !== undefined && x.now !== x.value) : []);

// Ryubing can have settings for one game, in games/<number>/Config.json: a copy of all settings. As long as you didn't change
// that file in Ryubing yourself, we renew it when your normal settings change. Controllers always follow the normal ones.
const stamp = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = (h * 33 + t.charCodeAt(i)) | 0; return `${t.length}.${h}`; };
const withValues = (text, set) => Object.entries(set).reduce((t, [k, v]) => putIn(t, k, () => v), text);
/** Other buttons for A, B, X and Y in one game only. Ryubing then uses the controls from the game's own file. */
const FACE_KEYS = ["use_input_global_config", "input_config", SWAP];
function withFace(text, way) {
  const from = getSetting(text, "use_input_global_config") ? s.config : text, all = structuredClone(getSetting(from, "input_config") ?? []), lists = getSetting(from, SWAP);
  for (const x of all) if (kindOf(x) === "pad" && x.right_joycon) for (const [k, v] of Object.entries(FACES("", { "right_joycon.button_a": "" }))) x.right_joycon[k.split(".")[1]] = v[WAYS.indexOf(way)];
  let t = putIn(text, "input_config", () => all);
  if (Array.isArray(lists) && listSpot(t, SWAP)) t = putIn(t, SWAP, () => lists);
  return getSetting(t, "use_input_global_config") === undefined ? t : putIn(t, "use_input_global_config", () => false);
}
const freshCopy = (set, way) => { let t = withValues(s.config, set); if (getSetting(t, "use_input_global_config") !== undefined) t = putIn(t, "use_input_global_config", () => true); return way ? withFace(t, way) : t; };
async function writeGame(id, text) { await call("fs.writeText", { root: "user", path: gameFile(id), text }); }
async function tune(id, set, slow = careful(id), face = s.local.tuned?.[id]?.face) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const all = (s.local.tuned ??= {}), old = all[id], text = await read("user", gameFile(id));
  if (text && !(old?.own && old.stamp === stamp(text))) { // these are settings that you made yourself in Ryubing
    const before = { ...(old?.before ?? {}) };
    for (const k of [...Object.keys(set), ...(face ? FACE_KEYS : [])]) before[k] ??= getSetting(text, k);
    let next = withValues(text, set);
    if (face) next = withFace(next, face);
    else if (old?.face) for (const k of FACE_KEYS) { if (before[k] !== undefined) next = putIn(next, k, () => before[k]); delete before[k]; }
    await writeGame(id, next); all[id] = { own: false, before, careful: slow, face };
  } else { const next = freshCopy(set, face); await writeGame(id, next); all[id] = { own: true, set, stamp: stamp(next), careful: slow, face }; }
  await saveLocal();
}
async function untune(id) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const old = s.local.tuned?.[id];
  if (!old) return;
  if (old.own) return tune(id, {}, false); // the same as your normal settings again, and it keeps following those
  await writeGame(id, withValues(await read("user", gameFile(id)), old.before)); delete s.local.tuned[id]; await saveLocal();
}
async function followNormal() {
  if (s.info.running || !s.config) return;
  let changed = false;
  for (const [id, x] of Object.entries(s.local.tuned ?? {})) {
    if (!x.own) continue;
    const text = await read("user", gameFile(id)), next = freshCopy(x.set, x.face);
    if (!text) delete s.local.tuned[id]; else if (stamp(text) !== x.stamp) s.local.tuned[id] = { own: false, careful: x.careful, face: x.face, before: Object.fromEntries([...Object.keys(x.set), ...(x.face ? FACE_KEYS : [])].map((k) => [k, getSetting(s.config, k)])) };
    else if (next !== text) { await writeGame(id, next); x.stamp = stamp(next); } else continue;
    changed = true;
  }
  if (changed) await saveLocal();
}

/** Games with their own choice for A, B, X and Y. It comes along from your other computers. */
async function settleFaces() {
  if (s.info.running || !s.config) return;
  for (const g of s.games.filter((x) => x.here && x.id)) {
    const want = WAYS.find((w) => w === s.face.games?.[g.id]) ?? null, now = s.local.tuned?.[g.id];
    if (want !== (now?.face ?? null)) await tune(g.id, now?.own ? now.set : {}, !!now?.careful, want);
  }
}
async function setGameFace(id, way) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const games = { ...s.face.games }; if (WAYS.includes(way)) games[id] = way; else delete games[id];
  await saveFace({ ...s.face, games }); await settleFaces();
}
const gameFaceBlocks = (g) => (!g.id || !s.faceNow ? [] : s.info.running ? [T("Close Ryubing to change the buttons A, B, X and Y of this game.")] : [
  { type: "select", id: "gameface", label: "The buttons A, B, X and Y in this game", value: s.face.games?.[g.id] ?? "", options: [["", "The same as in all games"], ...Object.entries(FACE_NAMES)].map(([id, title]) => ({ id, title })) },
  T("Does a mod show the letters of an Xbox controller in this game? Then choose by place, so the letters fit again.")]);

// Every computer writes down which update, DLC and mods a game has there. So the others can see what they miss. A mod that is
// still being synced has fewer files, and a game with half a mod goes wrong in strange ways.
const SETUPS = "OpenClient/setups", versionOf = (name) => Number(name?.match(/\[v(\d+)\]/i)?.[1] ?? 0), fileName = (p) => String(p ?? "").split(/[\\/]/).pop();
async function compareSetups() {
  if (!s.local.me) { s.local.me = Math.random().toString(36).slice(2, 10); await saveLocal(); }
  const others = [];
  for (const d of await list("user", SETUPS)) if (d.name.endsWith(".json") && d.name !== `${s.local.me}.json`) { const x = parse(await read("user", `${SETUPS}/${d.name}`)); if (x?.games) others.push(x); }
  const mine = { os: s.info.os, deck: isDeck(), games: {} };
  s.setup = {}; s.trouble = {};
  for (const g of s.games.filter((x) => x.here && x.id)) {
    const up = parse(await read("user", `games/${g.id}/updates.json`)), dlc = parse(await read("user", `games/${g.id}/dlc.json`)), mods = [];
    for (const m of (await list("user", `mods/contents/${g.id}`)).filter((f) => f.dir)) { const n = await call("fs.size", { with: [{ root: "user", path: `mods/contents/${g.id}/${m.name}` }] }).catch(() => null); if (n?.files) mods.push({ name: m.name, files: n.files, size: n.size }); }
    const here = { update: fileName(up?.selected), dlc: Array.isArray(dlc) ? dlc.map((x) => fileName(x.path ?? x.container_path)).filter(Boolean).sort() : [], mods };
    s.setup[g.id] = here;
    if (here.update || here.dlc.length || mods.length) mine.games[g.id] = here;
    const out = [], best = (l) => l.filter(({ x }) => x).sort((a, b) => b.n - a.n)[0], there = others.map((d) => ({ d, x: d.games[g.id] })).filter(({ x }) => x);
    const u = best(there.map(({ d, x }) => ({ d, x: x.update, n: versionOf(x.update) })));
    if (u && (!here.update || u.n > versionOf(here.update))) out.push(`Your ${deviceName(u.d)} uses the update "${u.x}". ${here.update ? `This computer has an older one: "${here.update}".` : "Here the game runs without an update."}`);
    else if (!here.update && mods.length) out.push("This game has mods, but no update. Most mods are made for one version of a game, and go wrong with another.");
    for (const name of new Set(there.flatMap(({ x }) => x.mods.map((m) => m.name)))) {
      const m = best(there.map(({ d, x }) => { const y = x.mods.find((z) => z.name === name); return { d, x: y, n: y?.files ?? 0 }; })), own = mods.find((z) => z.name === name);
      if (m && (own?.files ?? 0) < m.n) out.push(own ? `The mod "${name}" isn't complete here: ${own.files} of ${m.n} files. Wait until your backup is ready before you play.` : `The mod "${name}" of your ${deviceName(m.d)} isn't here.`);
    }
    const missing = [...new Set(there.flatMap(({ x }) => x.dlc))].filter((n) => !here.dlc.includes(n));
    if (missing.length) out.push(`This computer misses ${count(missing.length, "DLC file")} that you use elsewhere: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? " and more" : ""}.`);
    if (out.length) s.trouble[g.id] = out;
  }
  const path = `${SETUPS}/${s.local.me}.json`, text = JSON.stringify(mine);
  if (await read("user", path) !== text) await call("fs.writeText", { root: "user", path, text });
}
function troubleBlocks() {
  const l = s.games.filter((g) => s.trouble[g.id]);
  return l.length ? [{ type: "heading", text: "Not the same as on your other computers, or not complete" }, { type: "list", id: "trouble", items: l.map((g) => ({ id: g.ref, title: g.name, subtitle: s.trouble[g.id].join(" "), action: "Look" })) }] : [];
}

function adviceTab(g) {
  const blocks = [...status()], c = listed(g.id), wrong = s.trouble[g.id] ?? [], hint = HINTS[g.id], here = s.setup[g.id];
  if (!g.id) return { id: "advice", title: "Advice", blocks: [...blocks, T("Start the game once first. Then OpenClient knows which game it is.")] };
  blocks.push({ type: "heading", text: "1. Is everything here?" }, ...(wrong.length ? wrong.map(T) : [T(here?.update ? `Yes. It uses "${here.update}"${here.dlc.length ? ` and ${count(here.dlc.length, "DLC file")}` : ""}.` : "Nothing is missing, as far as OpenClient can see. It runs without an update.")]));
  if (wrong.length) blocks.push(T("Do this first: it causes stranger problems than any setting. Updates and DLC: put the files in your game folder, or download them from your backup, and open Ryubing once."), B("ryubing", "Open Ryubing"));
  if (hint && here?.mods.length) blocks.push(T(hint.text));
  blocks.push({ type: "heading", text: "2. What Ryubing's own list says" }, T(c ? `${REACH[c[0]]}${c.length > 1 ? ` Known: ${[...c.slice(1)].filter((x) => (x !== "M" || s.info.os === "macos") && (x !== "I" || !isDeck())).map((x) => PROBLEMS[x]).join(", ")}.` : ""}` : "This game isn't in it."));
  if (c.includes("A") && isDeck()) blocks.push(T("So some of these graphics problems can't be solved with a setting. A new version of Ryubing or SteamOS can."));
  const rows = rowsFor(g), mine = s.local.tuned?.[g.id];
  blocks.push({ type: "heading", text: `3. Settings that suit ${isDeck() ? "a Steam Deck" : "this computer"}` });
  if (!s.config) blocks.push(T("Install Ryubing first."));
  else if (!rows.length) blocks.push(T("They're good already. There's nothing to change."));
  else blocks.push(...rows.map((x) => T(`${x.title}: ${nameOfValue(x.key, x.now)} → ${nameOfValue(x.key, x.value)}. ${x.why}.`)), ...(s.info.running ? [T("Close Ryubing to use these.")] : [B("tune", "Use these for this game", { main: true })]));
  if (mine && !s.info.running && (!mine.own || Object.keys(mine.set).length)) blocks.push(T("This game has its own settings now. Your other games don't change."), B("untune", "Back to how it was"));
  blocks.push(T("The first time in a new place can stutter, also with the best settings. Ryubing then makes the graphics of your computer ready, and keeps them for next time."), ...reportBlocks(g));
  return { id: "advice", title: "Advice", blocks };
}

// ------------------------------------------------------------------ why did it stop? Ryubing's log, in plain words
//
// Ryubing writes down everything it does. After a crash the reason is near the end. These causes and fixes come from Ryubing's
// own help: https://docs.ryujinx.app/info/faq-&-troubleshooting. A short report is synced, so your other computers show it too.

/** [what the log says, the cause, what helps]. fix: "cpu", "shader", "memory", "mods" or "" */
const CAUSES = [
  [/ErrorOutOfDeviceMemory|ErrorOutOfHostMemory|OutOfMemoryException|Cannot allocate memory/, "The memory was full.", "Use the settings of part 3, close other programs, and restart the computer before you play.", []],
  [/ErrorDeviceLost/, "The graphics driver gave up.", "Clear the graphics cache, and install the newest SteamOS or driver.", ["shader"]],
  [/UndefinedInstructionException|opcode 0x00000000/, "The processor cache of this game is damaged.", "Clear it. Ryubing makes a new one.", ["cpu"]],
  [/No valid channel configuration found/, "It can't find a way to play sound.", "In Ryubing settings > Sound, choose another audio backend.", []],
  [/MissingKeyException|HashMismatch|InvalidNcaSignature|ResultFs\w*(Corrupt|Invalid\w*(Hash|Header))/i, "A file of the game, update or DLC is damaged, or Ryubing can't read it with your keys or firmware.", "Look which file is named below. Make a new copy of it, or update your own keys and firmware.", []],
  [/ServiceNotImplementedException/, "The game asks for a part of the Switch that Ryubing doesn't have.", "Look if there's a newer Ryubing. If it happens with a mod, test without it.", ["mods"]],
  [/Invalid memory access|InvalidMemoryRegionException|GuestBrokeExecution|The guest program broke execution/, "The game itself went wrong: it looked for something that wasn't there.", "This happens with a mod or save that doesn't fit the game version, or a damaged cache. Try the buttons one at a time, from top to bottom.", ["cpu", "memory", "mods"]],
  [/Unhandled exception caught/, "Ryubing itself went wrong.", "Clear the processor cache first. Does it stay? Then the lines below are what Ryubing's makers need.", ["cpu", "shader"]],
];
const lineOf = (text, re) => text.match(re)?.[1]?.trim() ?? "";
/** On Linux, Steam and Gamescope write notes to the place for errors. Ryubing marks those as errors too, but nothing is wrong. */
const NOISE = /\|E\| \.NET TP Worker\s+(\[Gamescope WSI\]|Fossilize INFO|(layer client flags|server hdr output enabled|hdr formats exposed to client|steam app id|window xid|wayland surface res id|flags|present mode|surface state|ATTENTION: default value of option|p?(application|engine)(Name|Version)|(app|engine|api) ?version|swapchain)\b)/i;
/** The settings that can make a game stop. They go in the report, so you can compare your computers. */
const TELLING = ["graphics_backend", "docked_mode", "res_scale", "memory_manager_mode", "dram_size", "enable_ptc"];
/** How it ended, from the system itself: [what happened, what may help]. OpenClient tells this since build 66. */
const HOW = {
  memory: ["The system stopped it, because the memory was full. Close other programs, and restart the computer before you play.", []],
  crash: ["It crashed so suddenly that Ryubing couldn't write down why. That happens in the graphics driver, or in Ryubing's own memory part. Try the buttons one at a time, from top to bottom.", ["shader", "cpu", "memory"]],
  stopped: ["Something else stopped it. Did you close it with Steam's menu? Then that was it, and all is well.", []],
  error: ["It stopped with an error, but didn't write down which.", ["cpu", "shader", "memory"]],
  ok: ["It closed normally.", []],
};
/** A log is long. This keeps what matters. */
function readLog(text) {
  const lines = text.split(/\r?\n/), id = (lineOf(text, /mods for Application (0100[0-9a-f]{12})/i) || lineOf(text, /title: (0100[0-9a-f]{12})/i)).toLowerCase();
  if (!id) return null;
  const bad = lines.map((l, i) => [l, i]).filter(([l]) => /\|E\||Unhandled exception|Exception:/.test(l) && !NOISE.test(l));
  let hit = null;
  for (const [l] of bad) hit = CAUSES.findIndex(([re]) => re.test(l)) === -1 ? hit : CAUSES.findIndex(([re]) => re.test(l)); // the last one counts
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  // The last error and the real end of the log. Those can be far apart.
  const last = bad.at(-1)?.[1] ?? -1, tail = Math.max(0, lines.length - 40);
  return { id, cause: hit ?? -1, version: lineOf(text, /Ryujinx Version: (.*)/), system: lineOf(text, /Operating System: (.*)/), ram: lineOf(text, /RAM: (.*)/), gpu: lineOf(text, /PrintGpuInformation: (.*)/), firmware: lineOf(text, /Firmware Version: (.*)/),
    update: fileName(lineOf(text, /Loading update NCA from '(.*)'/)), dlc: (text.match(/Found AddOnContent/g) ?? []).length, mods: [...new Set([...text.matchAll(/Found enabled mod '(.*?)'/g)].map((m) => m[1]))],
    played: lines.findLast((l) => /^\d\d:\d\d:\d\d/.test(l))?.slice(0, 8) ?? "", errors: [...new Set(bad.map(([l]) => l.slice(0, 300)))].slice(-12), around: last >= 0 && last < tail ? lines.slice(Math.max(0, last - 5), Math.min(last + 20, tail)).map((l) => l.slice(0, 300)) : [], end: lines.slice(tail).map((l) => l.slice(0, 300)) };
}
const REPORTS = "OpenClient/reports";
async function loadReports() {
  const logs = (await list("logs", "")).filter((f) => !f.dir && f.name.endsWith(".log")).sort((a, b) => b.time - a.time), path = `${REPORTS}/${s.local.me}.json`;
  const seen = logs[0] && `2.${logs[0].name}.${logs[0].size}`; // another number in front makes every computer read its log again
  if (seen && !s.info.running && s.local.log !== seen) {
    // The newest one can be from opening Ryubing without a game.
    for (const f of logs.slice(0, 3)) {
      const x = readLog(await call("fs.readText", { root: "logs", path: f.name, tail: 1000000 }).catch(() => ""));
      if (!x) continue;
      const own = await read("user", gameFile(x.id)), e = s.info.ended, ended = e && Math.abs(e.time - f.time) < 180 ? e : null;
      const now = { time: f.time, played: x.played, how: ended?.how, signal: ended?.signal ?? ended?.code ?? undefined, lowest: ended?.lowest, steamPad: ended?.steamPad };
      const runs = [now, ...(parse(await read("user", path))?.runs ?? []).filter((r) => r.time !== f.time)].slice(0, 8);
      const settings = Object.fromEntries(TELLING.map((k) => [k, getSetting(own || s.config, k)]).filter(([, v]) => v !== undefined));
      await call("fs.writeText", { root: "user", path, text: JSON.stringify({ os: s.info.os, deck: isDeck(), ...now, ...x, settings, ownSettings: !!own, runs }) });
      break;
    }
    s.local.log = seen; await saveLocal();
  }
  s.reports = [];
  for (const f of await list("user", REPORTS)) { const x = f.name.endsWith(".json") ? parse(await read("user", `${REPORTS}/${f.name}`)) : null; if (x?.id) s.reports.push({ ...x, mine: f.name === `${s.local.me}.json` }); }
  s.reports.sort((a, b) => b.mine - a.mine);
}

/** Every mod is a folder with "romfs" or "exefs" in it. Some are a few folders deeper. */
async function findMods(id) {
  const out = [], off = new Set((parse(await read("user", `games/${id}/mods.json`))?.mods ?? []).filter((m) => m.enabled === false).map((m) => m.path.replace(/\\/g, "/")));
  const look = async (rel, deep) => {
    const dirs = (await list("user", `mods/contents/${id}${rel}`)).filter((f) => f.dir).map((f) => f.name);
    if (rel && dirs.some((n) => /^(romfs|exefs|cheats)$/i.test(n))) out.push({ path: rel.slice(1), name: rel.split("/").pop(), on: ![...off].some((p) => p.endsWith(`/mods/contents/${id}${rel}`)) });
    else if (deep < 3) for (const n of dirs) await look(`${rel}/${n}`, deep + 1);
  };
  await look("", 0);
  return out;
}
/** Ryubing keeps a list per game of the mods that are off, with their full path. OpenClient fills in {user}. */
async function switchMod(id, mod, on) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const path = `games/${id}/mods.json`, full = `/mods/contents/${id}/${mod.path}`, old = (parse(await read("user", path))?.mods ?? []).filter((m) => !m.path.replace(/\\/g, "/").endsWith(full));
  await call("fs.writeText", { root: "user", path, fill: true, text: JSON.stringify({ mods: [...old, { name: mod.name, path: `{user}${full}`, enabled: on }] }, null, 2) });
  if (s.info.os !== "windows") return;
  const now = parse(await read("user", path)); // Ryubing compares it letter by letter
  now.mods.at(-1).path = now.mods.at(-1).path.replace(/\//g, "\\");
  await call("fs.writeText", { root: "user", path, text: JSON.stringify(now, null, 2) });
}

function reportBlocks(g) {
  const out = [{ type: "heading", text: "4. The last time you played" }], l = s.reports.filter((x) => x.id === g.id), logs = [];
  if (!l.length) return [...out, T("Nothing yet. After you play it, this says what went wrong, if something did.")];
  for (const r of l) {
    const c = CAUSES[r.cause], who = r.mine ? "Here" : `On your ${deviceName(r)}`;
    out.push(T(`${who}, ${date(r.time)}. It ran for ${r.played}. ${c ? `${c[1]} ${c[2]}` : HOW[r.how] ? HOW[r.how][0] : r.errors.length ? "Ryubing wrote down errors, but none that this module knows." : "Ryubing wrote down no error. Did you close it yourself? Then all is well. Did it stop suddenly? Then it crashed too fast to write down why, or the system stopped it."}`),
      T([r.update ? `Update: ${r.update}` : "Without an update", `${r.dlc} DLC`, r.mods.length ? `mods: ${r.mods.join(", ")}` : "no mods", `firmware ${r.firmware || "unknown"}`, `Ryubing ${r.version}`, r.ram && `memory: ${r.ram}`, r.lowest && `lowest free memory: ${r.lowest} MB`, r.signal && `end code ${r.signal}`].filter(Boolean).join(" · ")));
    if (r.errors.length || r.mine) logs.push(T(`The end of the log ${r.mine ? "here" : `on your ${deviceName(r)}`}:`), { type: "log", text: [...(r.around?.length ? [...r.around, "..."] : []), ...r.end].join("\n") });
  }
  const c = l[0].mine ? CAUSES[l[0].cause]?.[3] ?? HOW[l[0].how]?.[1] ?? ["cpu", "shader", "memory"] : [];
  if (s.info.running || !c.length) return [...out, ...logs];
  out.push({ type: "heading", text: "Things to try, one at a time" });
  if (g.cache?.includes("cpu")) out.push(B("clear:cpu", "Clear the processor cache of this game"));
  if (g.cache?.includes("shader") && c.includes("shader")) out.push(B("clear:shader", "Clear the graphics cache of this game"), T("After that it stutters more for a while, because it's made again."));
  if (c.includes("memory") && !careful(g.id)) out.push(B("careful", "Use memory more carefully (a bit slower)"));
  if (c.includes("mods") && g.modList?.some((m) => m.on)) out.push(T("Does it also crash without the mod? On the Mods tab you can switch it off. Only do that to test, and don't save: a save that was made with a mod can break without it."));
  return [...out, ...logs];
}
const careful = (id) => !!s.local.tuned?.[id]?.careful;
/** You chose the careful memory, so we don't advise the fast one again. */
const rowsFor = (g) => differs(s.gameConfig || s.config, wanted(g.id)).filter((x) => x.key !== "memory_manager_mode" || !careful(g.id));

// ------------------------------------------------------------------ screen

const installApp = () => call("ui.install").catch(() => { throw new Error("Press Install at the top of Ryubing's own page."); });
const setup = () => (s.info.installed ? [] : s.info.installing ? [T("Installing Ryubing...")] : [B("install", "Install Ryubing", { main: true })]);
const LAST = (g) => `${g.name} isn't on this computer. If you don't have it anywhere else, this deletes your last copy. That can't be undone.`;
const status = () => [...(s.busy ? [T(s.busy)] : []), ...(s.error ? [T(`⚠ ${s.error}`)] : []), ...(s.note ? [T(s.note)] : []), ...(s.info.copy === false || s.info.copy === undefined ? [T("Update OpenClient to back up and bring over saves.")] : [])];
const saveOf = (g) => (g.id ? s.saves.get(`${g.id}:user`) ?? s.saves.get(`${g.id}:device`) : null);
const about = (g) => [size(g.size), saveOf(g)?.files ? `saved ${date(saveOf(g).time)}` : "", g.busy ? "copying..." : g.saved ? "in your backup" : "", g.here ? "" : "not on this computer"].filter(Boolean).join(" · ");
const canPin = (g) => (s.pinned.includes(g.ref) ? "Remove from main page" : "Add to main page");
const ONCE = [{ id: "later", label: "Later" }, { id: "skip", label: "Leave it out" }];

/** Things that need an answer from you. */
function questions() {
  return [
    ...(s.waiting.length ? [{ type: "heading", text: "Saves that wait for the first start" }, T("Ryubing makes a place for a save when you start the game for the first time. Start it once, close it, and the save goes in."),
      { type: "list", id: "wait", items: s.waiting.map((x) => ({ id: x.key, title: nameOf(x.key), subtitle: `${x.asked ? "Waiting" : "From your other computer"} · saved ${date(x.time)}`, action: s.info.installed && !s.info.running ? "Start it once now" : "", more: x.asked ? [{ id: "skip", label: "Leave it out" }] : ONCE })) }] : []),
    ...(s.both.length ? [{ type: "heading", text: "Two different saves" }, T("These games have a save here, and another one in your backup. Which one do you want to keep playing? The other one is kept in OpenClient's save-backups."),
      { type: "list", id: "both", items: s.both.map((x) => ({ id: x.key, title: nameOf(x.key), subtitle: `Here: ${date(x.here)} · Backup: ${date(x.there)}`, action: "", more: [{ id: "here", label: "Keep the one here" }, { id: "there", label: "Use the one from the backup" }] })) }] : []),
  ];
}

function freshBlocks() {
  if (!s.fresh.length || !s.info.installed) return [];
  const names = [...new Set(s.fresh.map((x) => nameOf(x.game)))];
  return [{ type: "heading", text: "New updates or DLC" },
    T(`Ryubing doesn't know ${count(s.fresh.length, "file")} yet, for ${names.slice(0, 5).join(", ")}${names.length > 5 ? " and more" : ""}. It only looks for them when you open Ryubing itself, not when you start a game. So open it once, wait until it says that it added them, and close it. Is it still here after doing that twice? Then Ryubing can't read that file.`),
    ...(s.info.running ? [] : [B("ryubing", "Open Ryubing to add them", { main: true })])];
}

function gamesTab() {
  const q = s.query.toLowerCase(), items = s.games.filter((g) => g.name.toLowerCase().includes(q)), saved = s.games.filter((g) => g.saved);
  return { id: "games", title: "Games", blocks: [
    ...setup(), ...(s.folder ? [B("reload", "Refresh"), B("folder:roms", "Choose another folder"), B("folder:roms2", "Second folder"), B("ryubing", "Open Ryubing")] : []), ...status(), ...freshBlocks(), ...troubleBlocks(), ...questions(),
    ...(s.folder ? [] : [T("Choose the folder with your games. OpenClient only reads it: nothing is moved or changed. Do you have another emulator? Then look under From other emulators first, that finds your folder for you."), B("folder:roms", "Choose folder", { main: true }),
      T("OpenClient doesn't come with games and can't download them. Use copies of games that you own. Ryubing also needs the keys and firmware of your own console. You add those in Ryubing itself.")]),
    ...(s.games.length > 8 ? [{ type: "input", id: "search", label: "Search your games", value: s.query }] : []),
    ...(s.folder && !s.games.length ? [T(`No games found in ${s.folder}.`)] : []),
    { type: "list", id: "game", items: items.slice(0, 500).map((g) => ({
      id: g.ref, title: g.name, subtitle: about(g), action: g.here ? (s.info.installed ? "Play" : "") : g.busy ? "" : "Download",
      more: g.here ? [{ id: "edit", label: "Details" }, { id: "pin", label: canPin(g) }] : g.busy ? [] : [{ id: "forget", label: "Remove from backup", confirm: LAST(g) }],
      ...(s.info.backup && g.here && !g.busy && g.root === "roms" ? { on: g.saved, onLabel: "Back up" } : {}),
    })) },
    ...(s.extras.length ? [T(`${count(s.extras.length, "update or DLC file", "update and DLC files")} in these folders. Ryubing uses the newest update by itself. You can change that in Ryubing: right-click a game, then Manage Updates or Manage DLC.`)] : []),
    ...(saved.length ? [T(`${count(saved.length, "game")} in your backup, together ${size(saved.reduce((n, g) => n + (g.saved_size ?? g.size), 0))}. Never share that folder.`)] : []),
  ] };
}

function otherTab() {
  const e = s.source, blocks = [];
  if (!e) {
    blocks.push(T("Brings your saves, settings and game folders from another emulator to Ryubing. The other emulator is only read, so everything stays there."), B("find", s.sources.length ? "Look again" : "Look for other emulators", { main: !s.sources.length }), B("folder:other", "Choose a folder myself"), ...(s.sources.some((x) => x.root === "other") ? [B("folder:other2", "Another folder")] : []), ...status(),
      T("Is yours portable, or on another drive? Choose the folder it's in. Several emulators in one folder is fine: they all show up."));
    if (s.looked && !s.sources.length) blocks.push(T("Nothing found in the usual places."));
    blocks.push({ type: "list", id: "source", items: s.sources.map((x) => ({ id: idOfSource(x), title: x.name, subtitle: [x.where, count(new Set(x.saves.map((y) => y.game)).size, "game") + " with a save", x.mods.length ? count(x.mods.length, "mod") : "", x.dirs.length ? count(x.dirs.length, "game folder") : ""].filter(Boolean).join(" · "), action: "Look inside" })) });
    blocks.push(T("Console keys (prod.keys) and firmware don't come over. You add those of your own console in Ryubing itself, under Actions."));
    return { id: "other", title: "From other emulators", blocks };
  }
  const saves = e.saves.filter((x) => x.user === e.user || x.user === NOBODY).sort((a, b) => nameOf(a.key).localeCompare(nameOf(b.key)));
  blocks.push(B("back", "‹ All emulators"), ...status(), ...(s.info.running ? [T("Ryubing is open. Close it to bring something over.")] : []), { type: "heading", text: `Saves from ${e.name}` });
  if (e.kind === "ryujinx" && isEmpty() && e.saves.length) blocks.push(B("all", "Bring over everything", { main: true }), T("Ryubing has no saves here yet, so it can continue exactly where this one stopped: all saves, users, mods and settings."));
  if (e.users.length > 1) blocks.push({ type: "select", id: "user", label: "Whose saves?", value: e.user, options: e.users.map((u, i) => ({ id: u.id, title: `User ${i + 1}, ${count(u.n, "save")}` })) });
  blocks.push(saves.length ? { type: "list", id: "bring", items: saves.map((x) => {
    const here = s.saves.get(x.key), same = here?.files && here.print === x.print, asked = s.local.want[x.key];
    const what = same ? "the same as in Ryubing" : here?.files ? `Ryubing has one from ${date(here.time)}${here.time > x.time ? ", that's newer" : ""}` : here ? "nothing in Ryubing yet" : asked ? "waits for the first start in Ryubing" : "never started in Ryubing";
    return { id: x.key, title: nameOf(x.key) + (x.user === NOBODY ? " (shared by all users)" : ""), subtitle: `Saved ${date(x.time)} · ${what}`,
      action: s.info.running || same ? "" : here ? (here.files && here.time > x.time ? "Use this older one" : "Bring over") : s.info.installed ? "Start it once now" : "", more: here || asked ? [] : ONCE.slice(0, 1) };
  }) } : T("No saves found here."));
  if (e.mods.length) blocks.push({ type: "heading", text: "Mods" }, T("After you bring one over, it's in Ryubing for that game. On the Games tab, press Details and then Mods to see it. Big mods also make your backup bigger."),
    { type: "list", id: "oldmod", items: e.mods.map((m) => ({ id: m.id, title: m.name, subtitle: `${nameOf(m.game)} · ${size(m.size)}${m.here ? " · already in Ryubing" : ""}`, action: m.here || s.info.running ? "" : "Bring over" })) });
  if (e.old) {
    const rows = SETTINGS.map((x) => ({ ...x, there: e.old.get(x.from) })).filter((x) => x.there !== undefined).map((x) => ({ ...x, value: x.read(x.there, e), now: getSetting(s.config, x.key) }));
    blocks.push({ type: "heading", text: "Settings" });
    blocks.push(rows.length ? { type: "list", id: "setting", items: rows.map((x) => ({ id: x.key, title: x.title, subtitle: x.value === undefined ? "Ryubing has no setting that's the same. Set this one yourself" : x.value === x.now ? `${shown(x, x.value)}, the same as in Ryubing` : `${e.name}: ${shown(x, x.value)} · Ryubing: ${shown(x, x.now)}`, action: x.value === undefined || x.value === x.now || s.info.running ? "" : "Use this" })) } : T("You didn't change the resolution, language, region, docked mode or full screen there."));
    blocks.push(T("Controllers work differently in Ryubing. Set those there, once: your other computers get them too."));
  }
  if (e.dirs.length) {
    const now = getSetting(s.config, "game_dirs") ?? [];
    blocks.push({ type: "heading", text: "Game folders" }, T("Your games stay where they are. Nothing is copied."),
      { type: "list", id: "dir", items: e.dirs.map((d) => ({ id: d, title: d, subtitle: now.some((n) => samePath(n, d)) ? "Ryubing uses this folder too" : "", action: "Use this folder" })) });
  }
  return { id: "other", title: "From other emulators", blocks };
}

function gameTabs(g, back) {
  const tab = (id, title, blocks) => ({ id, title, blocks }), top = back ? [B("home", "‹ Back to games")] : [], save = saveOf(g);
  if (!g.here) return [tab("info", "Game", [...top, ...(g.busy ? [] : [B("get", "Download from your backup", { main: true }), B("forget", "Remove from backup", { confirm: LAST(g) })]), ...status(), T(about(g))])];
  return [
    tab("info", "Game", [...top, ...(s.info.installed ? [B("play", "Play", { main: true })] : setup()), B("pin", canPin(g)), ...status(), T([about(g), g.path, g.id ? `Number: ${g.id.toUpperCase()}` : ""].filter(Boolean).join("\n")),
      ...(s.info.backup && g.root === "roms" ? [g.busy ? T("This game is being copied. You can keep using OpenClient.") : { type: "toggle", id: "backup", label: `Keep a copy in your backup (${size(g.size)})`, value: g.saved }, ...extraBlocks(g)] : [])]),
    adviceTab(g),
    tab("saves", "Saves", [...status(), ...(save ? [T(save.files ? `Last saved ${date(save.time)}. ${count(save.files, "file")}, ${size(save.size)}.` : "No save yet. Save in the game first."), B("saveopen", "Open folder")] : [T(g.id ? "No save yet. Ryubing makes a place for it when you start the game." : "OpenClient doesn't know yet which save belongs to this file. Start the game once, then press Refresh. Or put the number of the game in the file name, like [0100ABCD00001000].")]),
      ...(s.info.backup ? [T("OpenClient keeps a copy of this save in your backup. It's renewed after you close Ryubing.")] : [])]),
    tab("mods", "Mods", [...status(), ...gameFaceBlocks(g), ...(g.id ? [B("modopen", "Open the mods folder"), T("Every mod has its own folder in there. Close Ryubing to switch one on or off."), ...(s.info.running ? [] : (g.modList ?? []).map((m) => ({ type: "toggle", id: `modon:${m.path}`, label: m.name, value: m.on })))] : [T("Start the game once first.")]),
      { type: "list", id: "mod", items: (g.mods ?? []).map((m) => ({ id: m.name, title: m.name, more: [{ id: "delete", label: "Delete" }] })) }]),
    tab("notes", "Notes", [...status(), { type: "editor", id: "notes", label: `Your notes about ${g.name}`, value: g.notes ?? "" }]),
  ];
}

function draw() {
  const open = s.view === "game" && s.cur, n = s.games.length;
  openclient.render({ title: open ? s.cur.name : "", badge: n ? count(n, "game") : "", tiles: s.cur ? { [s.cur.ref]: gameTabs(s.cur) } : {},
    tabs: open ? gameTabs(s.cur, true) : [gamesTab(), otherTab(), withSwap(controlsTab()), settingsTab(), { id: "shots", title: "Screenshots", blocks: [...status(), ...(s.shots.length ? [B("shotsopen", "Open folder")] : [T("No screenshots yet. Make them in Ryubing with F8.")]), { type: "images", id: "shot", items: s.shots.slice(0, 200).map((f) => ({ id: f.name, title: f.name, image: { root: "user", path: `screenshots/${f.name}` }, more: [{ id: "delete", label: "Delete" }] })) }] }] });
}

// ------------------------------------------------------------------ actions

const remove = (path) => call("fs.delete", { root: "user", paths: [path] });
const pick = (name, start) => call("ui.pickFolder", { name, start, title: name.startsWith("other") ? "The folder of your other emulator" : "The folder with your games" });
async function useFolder(name, start) {
  if (!await pick(name, start)) return false;
  if (s.local.told?.[name]) { delete s.local.told[name]; await saveLocal(); }
  await loadHome(); // this also tells Ryubing
  return true;
}

openclient.on("action", ({ id, item, value, action }) => {
  const [what, name] = id.split(":"), g = s.games.find((x) => x.ref === item), c = s.cur, e = s.source;
  switch (what) {
    case "install": return work("", installApp);
    case "reload": return work("Reading your games...", loadHome);
    case "ryubing": return work("Starting...", () => start());
    case "home": s.view = "home"; return work("Reading your games...", loadHome);
    case "search": s.query = value; return draw();
    case "folder": return work("Choose a folder...", async () => {
      if (!name.startsWith("other")) return void await useFolder(name);
      if (!await pick(name)) return;
      s.busy = "Looking for emulators in that folder..."; draw();
      await findSources(); s.looked = true;
      const there = s.sources.filter((x) => x.root === name);
      s.source = there.length === 1 ? there[0] : null; // more than one? Then you choose
      if (!there.length) throw new Error("There are no saves or settings of an emulator in that folder. Look for a folder that has \"nand\" (Yuzu and similar) or \"bis\" (Ryujinx) in it, and choose the one above it.");
    });
    case "game":
      if (value !== undefined) return work("", async () => { await call(value ? "games.save" : "games.forget", { path: g.path }); await loadHome(); const n = extrasOf(g).filter((x) => x.here && !x.saved).length; if (value && n) s.note = `This is only ${g.name} itself. It also has ${count(n, "update or DLC file", "update and DLC files")}: press Details if you want to keep those too.`; });
      if (action === "pin") return work("", () => togglePin(g));
      if (action === "forget") return work("", async () => { await forgetGame(g); await loadHome(); });
      if (action === "edit") return work("Reading...", async () => { await loadGame(item); s.view = "game"; });
      return g.here ? work("Starting...", () => start(g)) : work("", async () => { await getGame(g); await loadHome(); });

    case "find": return work("Looking for other emulators...", async () => { await findSources(); s.looked = true; });
    case "source": return work("", async () => { s.source = s.sources.find((x) => idOfSource(x) === item) ?? null; });
    case "back": s.source = null; return draw();
    case "user": e.user = value; return draw();
    case "all": return work("Copying. This can take a while...", () => takeAll(e));
    case "bring": { const x = e.saves.find((y) => y.key === item && (y.user === e.user || y.user === NOBODY)); return work("Copying the save...", () => (s.saves.has(item) ? bring(x) : later(x, action !== "later"))); }
    case "oldmod": return work("Copying the mod. A big one can take a while...", async () => {
      const m = e.mods.find((x) => x.id === item);
      if (s.info.running) throw new Error("Close Ryubing first.");
      await copy({ root: m.root, path: m.path }, `mods/contents/${m.game}/${m.name}`, true, m.name);
      m.here = true;
      s.note = `${m.name} is in Ryubing now. It's made for one version of ${nameOf(m.game)}, so if the game doesn't start, check that version or switch the mod off in Ryubing.`;
    });
    case "setting": return work("", async () => { const x = SETTINGS.find((y) => y.key === item), v = x.read(e.old.get(x.from), e); await setSetting(x.key, () => v); s.config = await read("user", "Config.json"); s.note = `${x.title} is now ${shown(x, v)}.`; });
    case "dir": return work("Choose this folder...", async () => {
      // OpenClient only reads folders that you choose yourself, so this opens the window at the right place.
      if (await useFolder(s.folder && !samePath(s.folder, item) ? "roms2" : "roms", item)) { s.config = await read("user", "Config.json"); s.note = "The games in it are on the Games tab now."; }
    });
    case "wait": return work("", async () => {
      const x = s.waiting.find((y) => y.key === item);
      if (action === "skip") { delete s.local.want[item]; if (x.print) s.local.skip[item] = x.print; await saveLocal(); return settle(); }
      await later(x, action !== "later");
    });
    case "both": return work("Copying the save...", async () => {
      const x = s.both.find((y) => y.key === item), save = s.saves.get(item);
      // Keeps the other one too, whichever you pick.
      if (action === "there") await putSave(x.other, save); else if (action === "here") await copy(save, copyPath(item)); else return;
      await loadHome();
    });

    case "trouble": return work("", async () => { s.view = "game"; await loadGame(item); });
    case "modon": return work("", async () => { const m = c.modList.find((x) => `modon:${x.path}` === id); if (!m) return; await switchMod(c.id, m, value); await loadGame(c.ref); s.note = `${m.name} is ${value ? "on" : "off"}.`; });
    case "clear": return work("Clearing...", async () => { if (["cpu", "shader"].includes(name) && await remove(`games/${c.id}/cache/${name}`)) { await loadGame(c.ref); s.note = "Cleared. The first start takes longer now."; } });
    case "careful": return work("", async () => { await tune(c.id, { ...(s.local.tuned?.[c.id]?.set ?? {}), memory_manager_mode: "HostMapped" }, true); await loadGame(c.ref); s.note = `${c.name} uses its memory more carefully now.`; });
    case "tune": return work("", async () => { await tune(c.id, { ...(s.local.tuned?.[c.id]?.set ?? {}), ...Object.fromEntries(rowsFor(c).map((x) => [x.key, x.value])) }); await loadGame(c.ref); s.note = `${c.name} uses these settings now.`; });
    case "untune": return work("", async () => { await untune(c.id); await loadGame(c.ref); s.note = "Back to how it was."; });
    case "deck": return work("", async () => { s.local.deck = value; await saveLocal(); });
    case "suit": return work("", async () => { for (const x of differs(s.config, wanted(""))) await setSetting(x.key, () => x.value); await loadHome(); s.note = "Changed for all games that don't have their own settings."; });
    case "setpage": s.page = value; return draw();
    case "set": return work("", () => changeOption(name, value));
    case "gameface": return work("", async () => { await setGameFace(c.id, value); await loadGame(c.ref); s.note = "Changed for this game only."; });
    case "swap": return work("", async () => { await setSwap(value); s.local.swap = value; await saveLocal(); s.swap = await swapNow(); });
    case "face": case "ctloff": case "ctlmine": case "ctltheirs": case "ctlundo": return controlsAction(what, name, value);

    case "play": return work("Starting...", () => start(c));
    case "pin": return work("", () => togglePin(c));
    case "get": return work("", async () => { await getGame(c); await loadHome(); await loadGame(c.ref); });
    case "getextras": return work("", async () => { await getGame(c); await loadHome(); await loadGame(c.ref); });
    case "extras": return work("", async () => { for (const x of extrasOf(c)) if (x.here && x.saved !== value) await call(value ? "games.save" : "games.forget", { path: x.path }); await loadHome(); await loadGame(c.ref); });
    case "forget": return work("", async () => { await forgetGame(c); s.cur = null; s.view = "home"; await loadHome(); });
    case "backup": return work("", async () => { await call(value ? "games.save" : "games.forget", { path: c.path }); await loadHome(); await loadGame(c.ref); });
    case "saveopen": return work("", () => call("ui.openFolder", { root: "user", path: saveOf(c).dir }));
    case "modopen": return work("", async () => {
      await call("fs.writeText", { root: "user", path: `mods/contents/${c.id}/README.txt`, text: `Put every mod for ${c.name} in its own folder, next to this file.\n` });
      await call("ui.openFolder", { root: "user", path: `mods/contents/${c.id}` });
    });
    case "mod": return work("Deleting...", async () => { if (await remove(`mods/contents/${c.id}/${item}`)) await loadGame(c.ref); });
    case "notes": return work("", async () => { await call("fs.writeText", { root: "user", path: notesPath(c), text: value }); c.notes = value; });
    case "shotsopen": return work("", () => call("ui.openFolder", { root: "user", path: "screenshots" }));
    case "shot": return work("Deleting...", async () => { if (await remove(`screenshots/${item}`)) await loadHome(); });
  }
});

const idle = async () => { while (s.busy) await new Promise((r) => setTimeout(r, 100)); };
/** You opened one of our tiles on the main page. */
openclient.on("open", async ({ tile }) => { await idle(); await work("Reading...", async () => { if (!s.games.some((g) => g.ref === tile)) await loadHome(); await loadGame(tile); }); });
/** Ryubing started or closed, or a copy is done. After closing, the copies of your saves are renewed. */
let again = false;
openclient.on("refresh", async () => {
  if (again) return;
  again = true;
  await idle();
  again = false;
  await work("Reading your games...", async () => { await loadHome(); if (s.sources.length) await findSources(); if (s.cur) await loadGame(s.cur.ref); });
});

work("Reading your games...", loadHome);
