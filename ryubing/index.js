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
  controls: null, swap: null, config: "", page: "system",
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
  s.shots = (await list("user", "screenshots")).filter((f) => /\.(png|jpe?g)$/i.test(f.name)).sort((a, b) => b.time - a.time);
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.ref) });
}

const notesPath = (g) => `OpenClient/notes/${(g.id || g.name).replace(/[^\p{L}\p{N}-]+/gu, "_")}.txt`;
async function loadGame(ref) {
  const g = s.games.find((x) => x.ref === ref);
  if (!g) { s.cur = null; s.view = "home"; return; }
  s.cur = { ...g, notes: await read("user", notesPath(g)), mods: g.id ? (await list("user", `mods/contents/${g.id}`)).filter((f) => f.dir) : [] };
}

const canStart = () => { if (!s.info.installed) throw new Error("Install Ryubing first."); };
async function start(g) { canStart(); await call("process.launch", { args: g ? [`{${g.root}}/${g.path}`] : [] }); }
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
/** `after`: when a version of Ryubing didn't write this line yet, it comes after that one. */
async function setSetting(key, change, fill, after) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const text = await read("user", "Config.json");
  const at = listSpot(text, key); // names of folders can have [ and ] in them
  if (!at && !spot(key).test(text) && after) {
    const [, end] = listSpot(text, after), next = `${text.slice(0, end)},\n  "${key}": ${JSON.stringify(change(undefined))}${text.slice(end)}`;
    if (parse(next) === null) throw new Error("Ryubing's settings file has something in it that this module doesn't understand. Nothing was changed.");
    return void await call("fs.writeText", { root: "user", path: "Config.json", text: next });
  }
  if (!at && !spot(key).test(text)) throw new Error("Start Ryubing once and close it. After that, its settings are there to change.");
  const value = JSON.stringify(change(getSetting(text, key)));
  const next = at ? text.slice(0, at[0]) + value + text.slice(at[1]) : text.replace(spot(key), (_, space) => `${space}"${key}": ${value}`);
  if (parse(next) === null) throw new Error("Ryubing's settings file has something in it that this module doesn't understand. Nothing was changed.");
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

function controlsTab() {
  const c = s.controls, l = s.local.controls ?? {}, blocks = [...status(),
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
const controlsAction = (what, name, value) => (what === "ctloff" ? work("", async () => { (s.local.controls ??= {}).off = !value; await saveLocal(); await settleControls(); })
  : what === "ctlundo" ? work("", () => undoControls(name)) : work("", () => chooseControls(name, what === "ctlmine")));

// Ryubing has one list with every player: the device, and what each button does.
const APP = "Ryubing", toJson = parse;
const WAITS = { pad: "Your other computers have controls for a controller. Choose your controller once in Ryubing (Options > Settings > Input), and close it. Then they come here.", keys: "Your other computers have controls for a keyboard. Choose the keyboard once in Ryubing's settings, and they come here." };
/** Belongs to the device itself, like how worn out a stick is. */
const DEVICE = /^(id|name|version|backend|controller_type|player_index|enable_dynamic_gamepad_swap|deadzone_(left|right)|range_(left|right)|trigger_threshold)$|^(motion|led)\b/;
const ONLY_SOME = /^(Paddle\d|Misc\d|Touchpad|Single\w+)$/;
const kindOf = (x) => (/^Gamepad/.test(x.backend) ? "pad" : x.backend === "WindowKeyboard" ? "keys" : "");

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
  const config = { ...FIRST, show_title_bar: s.info.os !== "windows", update_checker_type: "Off", input_config: [keyboardOne(STANDARD_KEYS)] };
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
    ...setup(), ...(s.folder ? [B("reload", "Refresh"), B("folder:roms", "Choose another folder"), B("folder:roms2", "Second folder"), B("ryubing", "Open Ryubing")] : []), ...status(), ...freshBlocks(), ...questions(),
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
    tab("saves", "Saves", [...status(), ...(save ? [T(save.files ? `Last saved ${date(save.time)}. ${count(save.files, "file")}, ${size(save.size)}.` : "No save yet. Save in the game first."), B("saveopen", "Open folder")] : [T(g.id ? "No save yet. Ryubing makes a place for it when you start the game." : "OpenClient doesn't know yet which save belongs to this file. Start the game once, then press Refresh. Or put the number of the game in the file name, like [0100ABCD00001000].")]),
      ...(s.info.backup ? [T("OpenClient keeps a copy of this save in your backup. It's renewed after you close Ryubing.")] : [])]),
    tab("mods", "Mods", [...status(), ...(g.id ? [B("modopen", "Open the mods folder"), T("Every mod has its own folder in there. You switch them on and off in Ryubing.")] : [T("Start the game once first.")]),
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

    case "setpage": s.page = value; return draw();
    case "set": return work("", () => changeOption(name, value));
    case "swap": return work("", async () => { await setSwap(value); s.local.swap = value; await saveLocal(); s.swap = await swapNow(); });
    case "ctloff": case "ctlmine": case "ctltheirs": case "ctlundo": return controlsAction(what, name, value);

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
