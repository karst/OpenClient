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
  controls: null, swap: null,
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
  await tellRyubing().catch(() => {});
  await findNew();
  await loadSaves();
  await settle();
  await settleControls().catch((e) => { s.error = `Controls: ${e.message}`; });
  await settleSwap().catch((e) => { s.error = `Controls: ${e.message}`; });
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
async function setSetting(key, change, fill) {
  if (s.info.running) throw new Error("Close Ryubing first.");
  const text = await read("user", "Config.json");
  const at = listSpot(text, key); // names of folders can have [ and ] in them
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
    if (!there) { await shareControls(kind, here, null, l); continue; }
    if (!differ(here, there)) {
      if (Object.keys(here).some((n) => !there[n])) await shareControls(kind, here, there, l); else l[kind] = { ...l[kind], here: print(here), there: print(there) };
      continue;
    }
    const was = l[kind], mine = was?.here !== print(here), theirs = was?.there !== print(there);
    if (!was || (mine && theirs)) s.controls.ask[kind] = true;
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

// Ryubing listens to one device per player. "Dynamic Input Swap" makes it listen to the keyboard and your controller, and
// use the one you touched last. It has two switches for that and a list of devices, so all three have to fit.
const MY_KEYS = "OpenClient"; // your own keys, as a profile of Ryubing. Without one it uses its standard keys
const SWAP = "player_input_assignments";
/** Player 1: null = this Ryubing can't do it, or there's no controller yet. */
async function swapNow() {
  const text = await read("user", "Config.json"), all = getSetting(text, "input_config"), lists = getSetting(text, SWAP);
  const one = Array.isArray(all) ? all.find((x) => x.player_index === "Player1") : null, mine = Array.isArray(lists) ? lists.find((x) => x.player_index === "Player1") : null;
  const pad = kindOf(one ?? {}) === "pad" || !!mine?.devices?.some((d) => d.type === "Controller");
  return { can: Array.isArray(lists) && !!one && pad, on: !!mine?.enable_dynamic_input_swap };
}
/** Writes your keys as a profile. Returns if there is one. */
async function writeKeys() {
  const keys = toJson(await read("user", setFile("keys")))?.slots?.Player1?.keys;
  if (!keys) return false;
  const out = { left_joycon_stick: {}, right_joycon_stick: {}, left_joycon: {}, right_joycon: {} };
  for (const [k, v] of Object.entries(keys)) { const [part, name] = k.split("."); if (out[part] && name && typeof v === "string") out[part][name] = v; }
  const path = `profiles/keyboard/${MY_KEYS}.json`, text = JSON.stringify({ ...out, version: 1, backend: "WindowKeyboard", id: "0", name: "All Keyboards", controller_type: "ProController", player_index: "Player1" }, null, 2);
  if (await read("user", path) !== text) await call("fs.writeText", { root: "user", path, text });
  return true;
}
async function setSwap(on) {
  const keys = on && await writeKeys();
  await setSetting("input_config", (l) => l.map((x) => (x.player_index === "Player1" ? { ...x, enable_dynamic_gamepad_swap: on } : x)));
  const one = getSetting(await read("user", "Config.json"), "input_config").find((x) => x.player_index === "Player1");
  await setSetting(SWAP, (l) => {
    const old = l.find((x) => x.player_index === "Player1") ?? { player_index: "Player1", devices: [] }, devices = [...(old.devices ?? [])];
    const need = (type, id) => { let d = devices.find((x) => x.type === type && (type === "Keyboard" || x.id === id)); if (!d) devices.push(d = { type, id, profile_name: null }); return d; };
    if (kindOf(one) === "pad") need("Controller", one.id);
    if (on) { const k = need("Keyboard", "0"); if (keys && !k.profile_name) k.profile_name = MY_KEYS; }
    return [...l.filter((x) => x.player_index !== "Player1"), { ...old, enable_dynamic_input_swap: on, devices }];
  });
}
/** On by itself, once per computer. After that it's up to you, here or in Ryubing. */
async function settleSwap() {
  s.swap = await swapNow();
  if (s.info.running) return;
  if (s.swap.can && s.local.swap === undefined) { await setSwap(true); s.local.swap = true; await saveLocal(); s.swap = await swapNow(); }
  else if (s.swap.on) await writeKeys(); // another computer may have changed your keys
}
const withSwap = (tab) => ({ ...tab, blocks: [...swapBlocks(), ...tab.blocks] });
function swapBlocks() {
  if (!s.swap) return [];
  if (!s.swap.can) return [T("Want to use your keyboard and a controller at the same time? First choose your controller once in Ryubing, under Settings > Input.")];
  if (s.info.running) return [T(`Keyboard and controller at the same time: ${s.swap.on ? "on" : "off"}. Close Ryubing to change it.`)];
  return [{ type: "toggle", id: "swap", label: "Keyboard and controller both work", value: s.swap.on }, T("Player 1 uses the one you touched last. In Ryubing this is called Dynamic Input Swap. When it's off, Ryubing only listens to the device you chose there.")];
}

/** Where a list in Config.json starts and ends. Brackets inside a text don't count. */
function listSpot(text, key) {
  const at = text.match(new RegExp(`^( {2}|\\t)"${key}":[ \\t]*(?=\\[)`, "m"));
  if (!at) return null;
  const from = at.index + at[0].length;
  for (let i = from, depth = 0, quote = false; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\") i++; else if (c === '"') quote = false; } else if (c === '"') quote = true;
    else if (c === "[" || c === "{") depth++; else if ((c === "]" || c === "}") && !--depth) return [from, i + 1];
  }
  return null;
}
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
  return out;
}
async function writeControls(kind, change) {
  const text = await read("user", "Config.json"), at = listSpot(text, "input_config"), all = parse(text.slice(...at));
  for (const [n, { set }] of Object.entries(change)) {
    const x = all.find((y) => kindOf(y) === kind && y.player_index === n);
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
    tabs: open ? gameTabs(s.cur, true) : [gamesTab(), otherTab(), withSwap(controlsTab()), { id: "shots", title: "Screenshots", blocks: [...status(), ...(s.shots.length ? [B("shotsopen", "Open folder")] : [T("No screenshots yet. Make them in Ryubing with F8.")]), { type: "images", id: "shot", items: s.shots.slice(0, 200).map((f) => ({ id: f.name, title: f.name, image: { root: "user", path: `screenshots/${f.name}` }, more: [{ id: "delete", label: "Delete" }] })) }] }] });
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
