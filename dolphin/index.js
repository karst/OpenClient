// Your GameCube and Wii games in OpenClient, played with Dolphin.
//
// This module contains no code from Dolphin. It reads the first bytes of your games to know which game it is, reads and
// writes the settings files that Dolphin documents, and starts Dolphin with its normal options (--exec, --user).
// It never downloads games and doesn't link to them: you bring your own.
//
//   roms   the folder with your games, which you choose
//          Also mods: a .json that Dolphin made with "Start with Riivolution Patches > Save as Preset"
//   user   Dolphin's own folder: saves, settings, screenshots, and the files of mods in Load/Riivolution
//   sys    comes with Dolphin on Windows: names and cheat codes of many games. Elsewhere we read the same
//          files from Dolphin's page on GitHub.

const call = openclient.call;
const SYS_WEB = "https://raw.githubusercontent.com/dolphin-emu/dolphin/master/Data/Sys";
const TYPES = /\.(iso|gcm|rvz|wia|gcz|ciso|wbfs|wad|tgc)$/i;

/** Everything the screen depends on. Change it, then call draw(). */
const s = {
  busy: "", error: "", note: "", info: {}, view: "home", query: "",
  folder: null, games: [], hidden: 0, pinned: [], names: null,
  want: new Set(), // mods that are being downloaded
  local: {}, controls: null, face: {}, faceNow: "",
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
  return { id, four: id.slice(0, 4), kind: wii ? "Wii" : "GameCube", title: ascii(h, 0x20, 0x60), disc: h[6], rev: h[7] };
}

const known = new Map(); // path and size -> what it is, so every file is read only once
async function gameNames() {
  if (s.names) return s.names;
  const text = (await read("sys", "wiitdb-en.txt")) || (await call("net.fetch", { url: `${SYS_WEB}/wiitdb-en.txt` }).catch(() => ""));
  if (!text) return new Map();
  return (s.names = new Map(text.split(/\r?\n/).map((l) => l.split(" = ")).filter((p) => p.length > 1).map(([id, ...n]) => [id.trim(), n.join(" = ").trim()])));
}
const fromFile = (path) => path.split("/").pop().replace(TYPES, "").replace(/\s*[[(].*$/, "").trim() || path;

// ------------------------------------------------------------------ mods (Riivolution patches)
//
// A mod is a .json with full paths to a game, and to an .xml that says which files of the game to replace. Those paths
// stop working when you move something, or on another computer. So we only use the names, find the files ourselves, and
// give Dolphin a copy with the right paths. Your own .json is never changed.

const MODS = "Load/Riivolution";
const parts = (p) => String(p ?? "").split(/[\\/]+/).filter(Boolean);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const up = (p) => p.split("/").slice(0, -1).join("/");
/** How many names at the end of two paths are the same. */
const tail = (a, b) => { const x = parts(a).reverse(), y = parts(b).reverse(); let n = 0; while (n < x.length && n < y.length && same(x[n], y[n])) n++; return n; };
const closest = (all, path, get = (x) => x) => all.map((x) => [tail(get(x), path), x]).filter(([n]) => n).sort((a, b) => b[0] - a[0])[0]?.[1];

/** All .xml files where patches normally are: Load/Riivolution, a folder in it, or "riivolution" in such a folder. */
async function patchFiles() {
  const out = [];
  const look = async (dir, depth) => { for (const f of await list("user", dir)) {
    if (!f.dir) { if (/\.xml$/i.test(f.name)) out.push(`${dir}/${f.name}`); }
    else if (depth === 0 || depth === 1 && same(f.name, "riivolution")) await look(`${dir}/${f.name}`, depth + 1);
  } };
  await look(MODS, 0);
  return out;
}

/** The files and the save folder that a patch uses, from the top of the "SD card". */
function readPatch(text) {
  const files = [], saves = [];
  let disc = "", own = "";
  for (const [, end, name, rest] of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([a-z]+)\b([^>]*)>/gi)) {
    const at = (k) => rest.match(new RegExp(`\\b${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined);
    if (name === "patch") { own = end || rest.trim().endsWith("/") ? "" : at("root") ?? ""; continue; }
    if (end) continue;
    if (name === "wiidisc") disc = at("root") ?? "";
    const file = { file: "external", folder: "external", savegame: "external", memory: "valuefile" }[name], ext = file && at(file);
    if (ext) (name === "savegame" ? saves : files).push(parts(/^[\\/]/.test(ext) ? ext : `${own || disc}/${ext}`).filter((p) => p !== "." && p !== ".."));
  }
  return { files: files.filter((p) => p.length), saves: saves.filter((p) => p.length) };
}

async function findPatch(old, all) {
  const xml = closest(all, old.xml);
  if (!xml) return null;
  const { files, saves } = readPatch(await read("user", xml)), dir = up(xml);
  // An .xml is usually in a folder "riivolution", next to the folder of the mod. Look which one is right.
  const roots = (dir === MODS ? [dir] : same(dir.split("/").pop(), "riivolution") ? [up(dir), dir] : [dir, up(dir)]).filter((r) => r === MODS || r.startsWith(`${MODS}/`));
  let best = { root: roots[0], tops: [] };
  for (const root of roots) {
    const here = await list("user", root);
    // "Others{$__region}" can be a few folders. Dolphin fills that in later, so take them all.
    const tops = here.filter((f) => files.some(([p]) => (p.includes("{$") ? f.name.toLowerCase().startsWith(p.split("{$")[0].toLowerCase()) : same(p, f.name)))).map((f) => f.name);
    if (tops.length > best.tops.length) best = { root, tops };
  }
  return { ...best, xml, saves, lost: files.length > 0 && !best.tops.length };
}

async function readMod(x, games, all) {
  if (x.size > 100000) return null;
  let j;
  try { j = JSON.parse(await read("roms", x.path)); } catch { return null; }
  if (j?.type !== "dolphin-game-mod-descriptor") return null;
  const base = closest(games, j["base-file"], (g) => g.path), old = Array.isArray(j.riivolution?.patches) ? j.riivolution.patches : [], found = [];
  for (const p of old) found.push(await findPatch(p, all));
  const piece = (path) => ({ root: "user", path }), ok = found.filter(Boolean);
  const text = JSON.stringify({ ...j, "base-file": `{roms}/${base?.path ?? parts(j["base-file"]).pop()}`,
    riivolution: { ...j.riivolution, patches: old.map((p, i) => (found[i] ? { ...p, root: `{user}/${found[i].root}`, xml: `{user}/${found[i].xml}` } : p)) } }, null, 2);
  const lost = old.map((p, i) => (!found[i] ? parts(p.xml).pop() || "The patch" : found[i].lost ? `The folder of ${parts(p.xml).pop()}` : "")).find(Boolean) ?? "";
  return {
    name: String(j["display-name"] || x.path.split("/").pop().replace(/\.json$/i, "")).slice(0, 200), base, wants: parts(j["base-file"]).pop() ?? "", lost, text,
    file: `OpenClient/mods/${x.path.replace(/\.json$/i, "").replace(/[^\w-]+/g, "_")}.json`,
    with: ok.flatMap((f) => [f.xml, ...f.tops.map((t) => `${f.root}/${t}`)]).map(piece),
    // Saves of the mod sync by themselves, like all saves. An old copy must never come back with the mod.
    without: ok.flatMap((f) => f.saves.map((p) => { const i = p.findIndex((n) => n.includes("{$")); return `${f.root}/${(i > 0 ? p.slice(0, i) : p).join("/")}`; })).map(piece),
    saves: ok.flatMap((f) => f.saves.map((p) => `${f.root}/${p.join("/")}`)),
  };
}
const written = new Map();
/** The copy that Dolphin gets. OpenClient fills in {roms} and {user}. */
async function writeMod(g, always) {
  if (!s.info.packs || !g.mod || g.mod.lost || !g.mod.base || (!always && written.get(g.path) === g.mod.text)) return;
  await call("fs.writeText", { root: "user", path: g.mod.file, text: g.mod.text, fill: true });
  written.set(g.path, g.mod.text);
}
/** Why a mod can't start, if so. */
const problem = (g) => (!g.mod ? "" : g.mod.lost ? `${g.mod.lost} isn't in Dolphin's folder ${MODS}.` : !g.mod.base ? `This mod needs ${g.mod.wants || "a game"}, and that isn't in your games folder.`
  : !g.mod.base.here ? `This mod needs ${g.mod.base.name}. ${g.mod.base.busy ? "That's being copied." : "Download that from your backup first."}` : "");

/** The same in a few words, for the list. */
const short = (g) => (!g.mod ? "" : g.mod.lost ? "files of the mod are missing" : !g.mod.base ? `needs ${g.mod.wants || "a game"}` : !g.mod.base.here ? "its game isn't on this computer" : "");

async function loadHome() {
  s.info = await call("system.info");
  const g = await call("games.list");
  s.folder = g.folder;
  s.hidden = 0;
  const found = g.games.filter((x) => TYPES.test(x.path)), presets = g.games.filter((x) => /\.json$/i.test(x.path)), names = found.length ? await gameNames() : new Map(), out = [];
  for (const x of found) {
    const key = `${x.path}|${x.size}`;
    if (x.here && !known.has(key)) known.set(key, await identify(x.path).catch(() => null));
    const k = known.get(key);
    // An .iso can be anything, like a Linux disc. Don't show those.
    if (x.here && !k) { s.hidden++; continue; }
    out.push({ ...x, ...(k ?? { id: "", four: "", kind: "", disc: 0 }), region: k ? REGIONS[k.four[3]] ?? "Europe" : "",
      name: (names.get(k?.id) || k?.title || fromFile(x.path)) + (k?.disc ? ` (disc ${k.disc + 1})` : "") });
  }
  const patches = presets.some((x) => x.here) ? await patchFiles() : [], games = [...out];
  for (const x of presets) {
    const mod = x.here ? await readMod(x, games, patches) : null;
    if (x.here && !mod) continue; // some other .json
    const b = mod?.base;
    // With the .json here but not the rest, the backup can still bring that back.
    out.push({ ...x, here: x.here && !(mod.lost && x.saved), mod: mod ?? { name: "", with: [], without: [], saves: [], text: "", lost: "", wants: "" }, id: b?.id ?? "", four: b?.four ?? "", kind: b?.kind ?? "", rev: b?.rev, region: b?.region ?? "", disc: 0,
      name: mod?.name ?? x.path.split("/").pop().replace(/\.json$/i, "") });
  }
  for (const m of out.filter((x) => x.mod && x.here)) {
    if (!s.info.running) await writeMod(m).catch(() => {});
    // You just downloaded this mod. Now we know which game it needs, so bring that too.
    if (s.want.delete(m.path) && m.mod.base && !m.mod.base.here && m.mod.base.saved && !m.mod.base.busy) await call("games.get", { path: m.mod.base.path }).catch((e) => { s.error = e.message; });
  }
  s.local = toJson(await read("user", LOCAL)) ?? {};
  await settleControls().catch((e) => { s.error = `Controls: ${e.message}`; });
  // Also for tiles on your main page, that start without us. Several mods can share one game.
  if (!s.info.running) for (const id of new Set(out.filter(hasPad).map((g) => padFile(g)))) await setPad(out.find((g) => hasPad(g) && padFile(g) === id)).catch(() => {});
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

// ------------------------------------------------------------------ controllers
//
// A game can say which controller profile it wants. Your computers share the settings of a game, but not their controllers:
// a profile for the buttons of a Steam Deck does nothing on a Windows PC. Dolphin also reads a file for the exact version
// of a game (SMNP01r1.ini), and that one wins. So there we put the controller of this computer. It isn't in the backup.
// Only for Windows: on a Steam Deck and Linux, the profiles you have there keep working as they did.

const PADS = {
  sideways: { kind: "Wii", title: "Controller, as a Wii Remote held sideways", lines: {
    "Buttons/A": "`Shoulder L`", "Buttons/B": "`Trigger L`", "Buttons/1": "`Button X`|`Button B`", "Buttons/2": "`Button A`", "Buttons/-": "Back", "Buttons/+": "Start", "Buttons/Home": "`Thumb R`",
    "D-Pad/Up": "`Pad N`|`Left Y+`", "D-Pad/Down": "`Pad S`|`Left Y-`", "D-Pad/Left": "`Pad W`|`Left X-`", "D-Pad/Right": "`Pad E`|`Left X+`",
    "Shake/X": "`Button Y`|`Shoulder R`|`Trigger R`", "Shake/Y": "`Button Y`|`Shoulder R`|`Trigger R`", "Shake/Z": "`Button Y`|`Shoulder R`|`Trigger R`",
    "Tilt/Left": "`Right X-`", "Tilt/Right": "`Right X+`", "Rumble/Motor": "`Motor L`|`Motor R`", "Options/Sideways Wiimote": "True" } },
  nunchuk: { kind: "Wii", title: "Controller, as a Wii Remote with Nunchuk", lines: {
    "Buttons/A": "`Button A`", "Buttons/B": "`Trigger R`|`Button B`", "Buttons/1": "`Button X`", "Buttons/2": "`Button Y`", "Buttons/-": "Back", "Buttons/+": "Start", "Buttons/Home": "`Thumb L`",
    "D-Pad/Up": "`Pad N`", "D-Pad/Down": "`Pad S`", "D-Pad/Left": "`Pad W`", "D-Pad/Right": "`Pad E`",
    "IR/Up": "`Right Y+`", "IR/Down": "`Right Y-`", "IR/Left": "`Right X-`", "IR/Right": "`Right X+`", "IR/Recenter": "`Thumb R`", "IR/Relative Input": "True",
    "Shake/X": "`Shoulder R`", "Shake/Y": "`Shoulder R`", "Shake/Z": "`Shoulder R`", "Rumble/Motor": "`Motor L`|`Motor R`", Extension: "Nunchuk",
    "Nunchuk/Buttons/C": "`Shoulder L`", "Nunchuk/Buttons/Z": "`Trigger L`", "Nunchuk/Stick/Up": "`Left Y+`", "Nunchuk/Stick/Down": "`Left Y-`", "Nunchuk/Stick/Left": "`Left X-`", "Nunchuk/Stick/Right": "`Left X+`" } },
  classic: { kind: "Wii", title: "Controller, as a Classic Controller", lines: { Extension: "Classic", "Rumble/Motor": "`Motor L`|`Motor R`",
    ...Object.fromEntries(Object.entries({ A: "Button B", B: "Button A", X: "Button Y", Y: "Button X", ZL: "Shoulder L", ZR: "Shoulder R", "-": "Back", "+": "Start", Home: "Thumb L" }).map(([k, v]) => [`Classic/Buttons/${k}`, `\`${v}\``])),
    ...Object.fromEntries(["Left", "Right"].flatMap((x) => [["Up", "Y+"], ["Down", "Y-"], ["Left", "X-"], ["Right", "X+"]].map(([k, v]) => [`Classic/${x} Stick/${k}`, `\`${x} ${v}\``]))),
    "Classic/Triggers/L": "`Trigger L`", "Classic/Triggers/R": "`Trigger R`", "Classic/Triggers/L-Analog": "`Trigger L`", "Classic/Triggers/R-Analog": "`Trigger R`",
    "Classic/D-Pad/Up": "`Pad N`", "Classic/D-Pad/Down": "`Pad S`", "Classic/D-Pad/Left": "`Pad W`", "Classic/D-Pad/Right": "`Pad E`" } },
  gamecube: { kind: "GameCube", title: "Controller, as a GameCube controller", lines: {
    "Buttons/A": "`Button A`", "Buttons/B": "`Button X`", "Buttons/X": "`Button B`", "Buttons/Y": "`Button Y`", "Buttons/Z": "`Shoulder R`", "Buttons/Start": "Start",
    ...Object.fromEntries([["Main Stick", "Left"], ["C-Stick", "Right"]].flatMap(([k, x]) => [["Up", "Y+"], ["Down", "Y-"], ["Left", "X-"], ["Right", "X+"]].map(([d, v]) => [`${k}/${d}`, `\`${x} ${v}\``]))),
    "Triggers/L": "`Trigger L`", "Triggers/R": "`Trigger R`", "Triggers/L-Analog": "`Trigger L`", "Triggers/R-Analog": "`Trigger R`",
    "D-Pad/Up": "`Pad N`", "D-Pad/Down": "`Pad S`", "D-Pad/Left": "`Pad W`", "D-Pad/Right": "`Pad E`", "Rumble/Motor": "`Motor L`|`Motor R`" } },
};
const PAD_OF = { Wii: { key: "WiimoteProfile1", dir: "Config/Profiles/Wiimote", main: "Config/WiimoteNew.ini", first: "Wiimote1", standard: "`Click 0`" }, GameCube: { key: "PadProfile1", dir: "Config/Profiles/GCPad", main: "Config/GCPadNew.ini", first: "GCPad1", standard: "`X`" } };
/** Kinds of controllers that Windows doesn't have. */
const elsewhere = (device) => /^(SteamDeck|evdev|XInput2|Quartz|Pipe|Android)\/|^SDL\/\d+\/Steam Deck/i.test(device);
const padFile = (g) => `GameSettings/${g.id}r${g.rev}.ini`;
/** Can this game have its own controller here? */
const hasPad = (g) => s.info.os === "windows" && g.here && g.id.length === 6 && g.rev >= 0 && g.rev <= 9 && !!PAD_OF[g.kind];
/** How a game is held, if we know better than "with a Nunchuk". */
const usual = (g) => (g.kind === "GameCube" ? "gamecube" : g.id.startsWith("SMN") ? "sideways" : "nunchuk");

/** What Dolphin would use by itself, and if that can work on this computer. */
async function padNow(g) {
  const p = PAD_OF[g.kind], name = get(parse(await read("user", iniPath(g))), "Controls", p.key);
  if (name) {
    const profile = parse(await read("user", `${p.dir}/${name}.ini`)), device = get(profile, "Profile", "Device");
    return { name, works: name.includes(",") || !!device && !elsewhere(device) };
  }
  const main = parse(await read("user", p.main)), device = get(main, p.first, "Device"), button = get(main, p.first, "Buttons/A");
  // Dolphin starts out with the keyboard. If you never changed that, a controller that's there is the better choice.
  const untouched = !device || (/Keyboard Mouse$/.test(device) && (!button || button === p.standard));
  return { name: "", works: !elsewhere(device) && !(untouched && s.info.controller) };
}
/** choice: "" = we decide, "dolphin", one of PADS, or "own:<name>" for a profile you made in Dolphin. */
async function setPad(g, choice) {
  const p = PAD_OF[g.kind], path = padFile(g), old = await read("user", path), ini = parse(old);
  choice ??= get(ini, "OpenClient", "Controller");
  // A layout that you made on another computer is a better guess than one of ours.
  const now = await padNow(g), copy = now.name && !now.works ? await forHere(g, now.name) : null, shared = await sharedPad(g);
  const use = choice && (choice !== "shared" || shared) && (choice !== "copy" || copy) ? choice : now.works ? "dolphin" : copy ? "copy" : shared ? "shared" : usual(g);
  const pad = (PADS[use] && { lines: faced(PADS[use].lines) }) ?? { copy: copy && { lines: copy }, shared: shared && { lines: shared } }[use];
  const name = pad ? `OpenClient_${use === "copy" ? `copy_${now.name}` : use}` : use.startsWith("own:") ? use.slice(4) : "";
  if (pad) {
    const file = `${p.dir}/${name}.ini`, text = ["[Profile]", "Device = XInput/0/Gamepad", ...Object.entries(pad.lines).map(([k, v]) => `${k} = ${v}`), ""].join("\n");
    if ((await read("user", file)) !== text) await call("fs.writeText", { root: "user", path: file, text });
  }
  set(ini, "Controls", p.key, name);
  set(ini, "OpenClient", "Controller", choice);
  const text = write(ini);
  if (text.trim() !== old.trim()) await call("fs.writeText", { root: "user", path, text });
  return { choice, use, now, copy: !!copy, shared: !!shared };
}
async function loadPad(c) {
  if (!hasPad(c)) return null;
  const p = PAD_OF[c.kind], own = [];
  for (const f of await list("user", p.dir)) {
    if (f.dir || !/\.ini$/i.test(f.name) || f.name.startsWith("OpenClient_")) continue;
    if (!elsewhere(get(parse(await read("user", `${p.dir}/${f.name}`)), "Profile", "Device"))) own.push(f.name.slice(0, -4));
  }
  return { ...(s.info.running ? { choice: get(parse(await read("user", padFile(c))), "OpenClient", "Controller"), use: "", now: await padNow(c) } : await setPad(c)), own };
}
function padBlocks(c) {
  if (!c.pad) return [];
  const { choice, use, now, own } = c.pad, more = { ...(c.pad.copy ? { copy: `Your profile "${now.name}", for the controller here` } : {}), ...(c.pad.shared ? { shared: "The same controller layout as on your other computers" } : {}) }, what = PADS[use]?.title ?? more[use] ?? "As in Dolphin";
  const options = { "": `Automatic${use ? `: ${what}` : ""}`, ...more, ...Object.fromEntries(Object.entries(PADS).filter(([, x]) => x.kind === c.kind).map(([id, x]) => [id, x.title])), dolphin: "As in Dolphin", ...Object.fromEntries(own.map((n) => [`own:${n}`, `Your profile "${n}"`])) };
  return [
    { type: "select", id: "pad", label: "Controls on this computer", value: choice in options ? choice : "", options: Object.entries(options).map(([id, title]) => ({ id, title })) },
    ...(now.name && !now.works ? [T(`This game normally uses your profile "${now.name}", but that's for another kind of device, like a Steam Deck. So it can't work on this computer${c.pad.copy ? " as it is. OpenClient made a version of it that does" : ""}.`)] : []),
    ...(PADS[use] || more[use] ? [T("For an Xbox-like controller. A Steam Controller works too, if you start OpenClient from Steam and choose a Gamepad layout there.")] : []),
  ];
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

// Dolphin has a section per player, in GCPadNew.ini and WiimoteNew.ini. "Device" says which controller, the rest is the layout.
const APP = "Dolphin", LOCAL = "OpenClient/local.json"; // LOCAL is only for this computer, and stays out of the backup
const toJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
const saveLocal = () => call("fs.writeText", { root: "user", path: LOCAL, text: JSON.stringify(s.local) });
const WAITS = { pad: "Your other computers have controls for a controller. Choose your controller once in Dolphin (Controllers), and close it. Then they come here.", keys: "Your other computers have controls for a keyboard. Choose the keyboard once in Dolphin, and they come here." };
const PLAYERS = [["Config/GCPadNew.ini", "GCPad"], ["Config/WiimoteNew.ini", "Wiimote"]].flatMap(([file, n]) => [1, 2, 3, 4].map((i) => ({ file, name: n + i })));
/** Belongs to the device itself, like how worn out a stick is, or that you use a real Wii Remote. */
const DEVICE = /^(Device|Source)$|\/(Calibration|Dead Zone|Center)$/;

// Every kind of device has its own names. In the sets we use those of Windows. Dolphin understands these for SDL too.
const flip = (o) => Object.fromEntries(Object.entries(o).map(([a, b]) => [b, a]));
const PLAIN = ["Button A", "Button B", "Button X", "Button Y", "Pad N", "Pad S", "Pad W", "Pad E", "Start", "Back", "Guide", "Shoulder L", "Shoulder R", "Thumb L", "Thumb R", "Trigger L", "Trigger R", "Motor L", "Motor R", ...["Left", "Right"].flatMap((x) => ["X-", "X+", "Y-", "Y+"].map((y) => `${x} ${y}`))];
const SDL = { "Button S": "Button A", "Button E": "Button B", "Button W": "Button X", "Button N": "Button Y" };
const DECK = { A: "Button A", B: "Button B", X: "Button X", Y: "Button Y", L1: "Shoulder L", R1: "Shoulder R", L2: "Trigger L", R2: "Trigger R", L3: "Thumb L", R3: "Thumb R", "L2 Full Pull": "Trigger L", "R2 Full Pull": "Trigger R", View: "Back", Menu: "Start", Steam: "Guide",
  "D-Pad Up": "Pad N", "D-Pad Down": "Pad S", "D-Pad Left": "Pad W", "D-Pad Right": "Pad E", ...Object.fromEntries(["Left", "Right"].flatMap((x) => ["X-", "X+", "Y-", "Y+"].map((y) => [`${x} Stick ${y}`, `${x} ${y}`]))) };
const LINUX = { Up: "UP", Down: "DOWN", Left: "LEFT", Right: "RIGHT", Return: "RETURN", space: "SPACE", Tab: "TAB", Escape: "ESCAPE", BackSpace: "BACK", Shift_L: "LSHIFT", Shift_R: "RSHIFT", Control_L: "LCONTROL", Control_R: "RCONTROL", Alt_L: "LMENU", Alt_R: "RMENU",
  Prior: "PRIOR", Next: "NEXT", Home: "HOME", End: "END", Insert: "INSERT", Delete: "DELETE", minus: "MINUS", equal: "EQUALS", comma: "COMMA", period: "PERIOD", slash: "SLASH", semicolon: "SEMICOLON", apostrophe: "APOSTROPHE", grave: "GRAVE", backslash: "BACKSLASH", bracketleft: "LBRACKET", bracketright: "RBRACKET",
  "Click 1": "Click 0", "Click 2": "Click 2", "Click 3": "Click 1" };
const KEYS = /^([A-Z0-9]|F\d{1,2}|Shift|Ctrl|Alt|Cursor [XY][+-])$/;
function deviceOf(device) {
  if (/^XInput\//.test(device)) return { kind: "pad", names: {}, knows: (n) => PLAIN.includes(n) };
  if (/^SDL\//.test(device)) return { kind: "pad", names: SDL, knows: (n) => PLAIN.includes(n), same: true };
  if (/^SteamDeck\//.test(device)) return { kind: "pad", names: DECK, knows: (n) => PLAIN.includes(n) };
  if (/^DInput\/\d+\/Keyboard Mouse$/.test(device)) return { kind: "keys", names: {}, knows: (n) => KEYS.test(n) || Object.values(LINUX).includes(n) };
  if (/^XInput2\//.test(device)) return { kind: "keys", names: LINUX, knows: (n) => KEYS.test(n) || Object.values(LINUX).includes(n) };
  return null;
}
/** One line of a layout in the names of another device. null = there's something in it that only this device has. */
function inNames(value, names, knows) {
  let ok = true;
  // Always between ` marks, because Dolphin needs those for names with a space, and accepts them for all others.
  const word = (n) => { const x = names[n] ?? n; if (!knows(x)) ok = false; return `\`${x}\``; };
  // Numbers and yes or no aren't buttons. Neither are the names of an extension, like Nunchuk.
  if (/^(-?[\d.]+|True|False|None|Nunchuk|Classic|Guitar|Drums|Turntable|uDraw GameTablet|Drawsome Tablet|TaTaCon|Shinkansen)$/i.test(value)) return value;
  const out = value.includes("`") ? value.split(/(`[^`]*`)/).map((x) => (x.startsWith("`") ? word(x.slice(1, -1)) : x.replace(/[A-Za-z][\w]*/g, word))).join("") : names[value] || knows(value) ? word(value) : value.replace(/[A-Za-z][\w]*/g, word);
  return ok ? out : null;
}
const buttons = (ini, name) => { const out = {}; for (const l of lines(ini, name)) { const k = keyOf(l), v = k && l.replace(/^[^=]*=\s*/, "").trim(); if (v) out[k] = v; } return out; };
function layoutOf(all, d) {
  const slot = { keys: {}, own: [] };
  for (const [k, v] of Object.entries(all)) { if (DEVICE.test(k)) continue; const x = inNames(v, d.names, d.knows); if (x === null) slot.own.push(k); else slot.keys[k] = x; }
  return slot;
}
/** [by letter, by place], in the names of Windows. On a GameCube controller A is the big button, with B on the left and X on the right. */
const FACES = (name, keys) => Object.fromEntries(Object.entries(/^GCPad/.test(name) ? { "Buttons/A": "AA", "Buttons/B": "BX", "Buttons/X": "XB", "Buttons/Y": "YY" } : keys.Extension === "Classic" ? { "Classic/Buttons/A": "AB", "Classic/Buttons/B": "BA", "Classic/Buttons/X": "XY", "Classic/Buttons/Y": "YX" } : {})
  .map(([k, v]) => [k, [...v].map((x) => `\`Button ${x}\``)]));
/** On Windows our own layouts work without a controller in Dolphin's settings. Those go by place, if you chose nothing. */
const NO_PAD = () => (s.info.os === "windows" ? s.face.all ?? "place" : "");
const FACE_TEXT = "Games show the letters of a GameCube or Classic controller, and those sit in other places than on most controllers. It doesn't matter for a Wii Remote.";
/** One of our own layouts, with the letters or places that you chose. */
const faced = (lines) => { const f = FACES("Classic/Buttons/A" in lines ? "Wiimote1" : "Buttons/Y" in lines ? "GCPad1" : "", lines); return WAYS.includes(s.face?.all) ? { ...lines, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[WAYS.indexOf(s.face.all)]])) } : lines; };
/** Ryubing's module knows the standard layout. Here we always ask. */
const untouched = () => false;
async function readControls() {
  const out = { pad: {}, keys: {}, odd: [] }, files = {};
  for (const { file, name } of PLAYERS) {
    files[file] ??= parse(await read("user", file));
    const all = buttons(files[file], name), device = all.Device ?? "", d = deviceOf(device);
    if (!device) continue;
    if (!d) { out.odd.push(`everything of ${device.split("/").slice(2).join("/") || device}`); continue; }
    const slot = layoutOf(all, d);
    if (!Object.keys(slot.keys).length) continue;
    out[d.kind][name] = slot; out.odd.push(...slot.own.map((k) => `${k} (${all[k].replace(/`/g, "")})`));
  }
  return out;
}
async function writeControls(kind, change) {
  for (const file of new Set(PLAYERS.map((p) => p.file))) {
    const old = await read("user", file), ini = parse(old);
    for (const { name } of PLAYERS.filter((p) => p.file === file && change[p.name])) {
      const d = deviceOf(get(ini, name, "Device")), back = d.same ? {} : { ...flip(d.names), ...(d.names === DECK ? { "Trigger L": "L2", "Trigger R": "R2" } : {}) }, { set: to, gone } = change[name];
      if (d.kind !== kind) continue;
      for (const [k, v] of Object.entries(to)) set(ini, name, k, inNames(v, back, () => true));
      for (const k of gone) set(ini, name, k, "");
    }
    const text = write(ini);
    if (text.trim() !== old.trim()) await call("fs.writeText", { root: "user", path: file, text });
  }
}

/** A profile that you made on a Steam Deck, for the controller of this computer. */
async function forHere(g, name) {
  const profile = parse(await read("user", `${PAD_OF[g.kind].dir}/${name}.ini`)), all = buttons(profile, "Profile"), d = deviceOf(all.Device ?? "");
  const keys = d?.kind === "pad" ? layoutOf(all, d).keys : {};
  return Object.values(keys).filter((v) => v.includes("`")).length >= 4 ? keys : null;
}
// Not when a game wants the Wii Remote sideways: with a Nunchuk attached it only asks you to remove that.
const sharedPad = async (g) => { const x = toJson(await read("user", setFile("pad")))?.slots?.[PAD_OF[g.kind].first]?.keys; return x && Object.keys(x).length >= 4 && !s.local.controls?.off && !(usual(g) === "sideways" && x.Extension) ? x : null; };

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
  // Some mods keep their own save, next to their files.
  for (const p of c.mod?.saves ?? []) {
    const path = p.replaceAll("{$__gameid}", c.id.slice(0, 3)).replaceAll("{$__region}", c.id[3]).replaceAll("{$__maker}", c.id.slice(4)), files = await list("user", path);
    if (files.length) out.push({ path, title: "Save of this mod", about: `${count(files.length, "file")} · ${date(Math.max(...files.map((f) => f.time)))}` });
  }
  if (c.kind === "Wii" && !c.mod?.saves.length) for (const group of ["00010000", "00010001", "00010004"]) {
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
  if (c.mod && !part) c.pack = s.info.packs && !c.mod.lost ? await call("fs.size", { with: c.mod.with, without: c.mod.without }).catch(() => null) : null;
  if (need("ini")) c.ini = parse(await read("user", iniPath(c)));
  if (need("saves")) {
    c.saves = await loadSaves(c);
    c.states = (await list("user", "StateSaves")).filter((f) => new RegExp(`^${c.id}\\.s\\d+$`).test(f.name)).map((f) => ({ path: `StateSaves/${f.name}`, title: `Slot ${Number(f.name.split(".s").pop())}`, about: `${size(f.size)} · ${date(f.time)}` }));
  }
  if (need("ini")) c.pad = await loadPad(c);
  if (need("shots")) c.shots = (await list("user", `ScreenShots/${c.id}`)).filter((f) => /\.(png|jpe?g)$/i.test(f.name)).sort((a, b) => b.time - a.time);
  if (need("textures")) c.textures = (await list("user", `Load/Textures/${c.id}`)).filter((f) => f.name !== README);
  if (need("notes")) c.notes = await read("user", notesPath(c));
  if (need("cheats") && c.cheats) await loadCheats(c);
}
const notesPath = (c) => `OpenClient/notes/${c.id}${c.mod ? `-${c.mod.file.split("/").pop().replace(/\.json$/, "")}` : ""}.txt`;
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
const startArgs = (g, state) => ["-b", "-e", g.mod && s.info.packs ? `{user}/${g.mod.file}` : `{roms}/${g.path}`, ...(state ? ["-s", `{user}/${state}`] : [])];
async function start(path, state) {
  if (!s.info.installed) return installApp();
  if (s.info.running) throw new Error("Dolphin is already open. Close it first.");
  const g = s.games.find((x) => x.path === path), no = problem(g);
  if (no) throw new Error(no);
  await writeMod(g, true);
  if (hasPad(g)) await setPad(g).catch(() => {});
  await tellDolphin().catch(() => {});
  await call("process.launch", { args: startArgs(g, state), title: g.name, artwork: g.name.replace(/ \(disc \d+\)$/, "") });
}
async function togglePin(g) {
  if (s.pinned.includes(g.path)) await call("library.unpin", { id: g.path });
  else await call("library.pin", { id: g.path, title: g.name, subtitle: g.mod ? "Mod, in Dolphin" : `${g.kind}, in Dolphin`, artwork: g.name.replace(/ \(disc \d+\)$/, ""), args: startArgs(g) });
  s.pinned = await call("library.pins", { ids: s.games.map((x) => x.path) });
}
async function getGame(g) {
  if (g.mod) s.want.add(g.path);
  await call("games.get", { path: g.path });
}
/** OpenClient shows a warning the first time, and nothing happens until you agree. */
async function backup(g, on) {
  if (on && g.mod && problem(g) && (g.mod.lost || !g.mod.base)) throw new Error(problem(g));
  await call(on ? "games.save" : "games.forget", { path: g.path, ...(on && g.mod ? { pack: { text: g.mod.text, with: g.mod.with, without: g.mod.without } } : {}) });
  await loadHome();
}

// ------------------------------------------------------------------ screen

/** OpenClient asks for your OK and shows where it comes from. Older versions don't have this yet. */
const installApp = () => call("ui.install").catch(() => { throw new Error("Press Install at the top of Dolphin's own page."); });
const setup = () => (s.info.installed ? [] : s.info.installing ? [T("Installing Dolphin...")] : [B("install", "Install Dolphin", { main: true })]);
const LAST = (g) => `${g.name} isn't on this computer. If you don't have it anywhere else, this deletes your last copy. That can't be undone.`;
const status = () => [...(s.busy ? [T(s.busy)] : []), ...(s.error ? [T(`⚠ ${s.error}`)] : []), ...(s.note ? [T(s.note)] : [])];
const about = (g) => [...(g.mod ? [g.mod.base ? `Mod of ${g.mod.base.name}` : "Mod", g.saved && !g.here ? size(g.saved_size ?? g.size) : ""] : [g.kind, g.region, size(g.size)]), g.busy ? "copying..." : g.saved ? "in your backup" : "", g.here ? short(g) : "not on this computer"].filter(Boolean).join(" · ");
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
      id: g.path, title: g.name, subtitle: about(g), action: g.here ? (s.info.installed && !problem(g) ? "Play" : "") : g.busy ? "" : "Download",
      more: g.here ? [{ id: "edit", label: "Details" }, { id: "pin", label: canPin(g) }] : g.busy ? [] : [{ id: "forget", label: "Remove from backup", confirm: LAST(g) }],
      ...(s.info.backup && g.here && !g.busy && (!g.mod || s.info.packs) ? { on: g.saved, onLabel: "Back up" } : {}),
    })) },
    ...(s.hidden ? [T(`${count(s.hidden, "other file")} in this folder ${s.hidden === 1 ? "isn't" : "aren't"} a GameCube or Wii game.`)] : []),
    ...(saved.length ? [T(`${count(saved.length, "game")} in your backup, together ${size(saved.reduce((n, g) => n + (g.saved_size ?? g.size), 0))}. Never share that folder.`)] : []),
    ...(s.info.backup ? [] : [T("Choose a backup folder in Settings > Backup to also copy games to it.")]),
  ] }, controlsTab()];
}

/** A mod needs two things in your backup: its own files, and the game itself. */
function modBackup(c) {
  if (!s.info.backup) return [];
  if (!s.info.packs) return [T("Update OpenClient to also back up mods.")];
  const b = c.mod.base;
  return [
    c.busy ? T("This mod is being copied. You can keep using OpenClient.") : { type: "toggle", id: "backup", label: `Keep a copy of this mod in your backup${c.pack ? ` (${size(c.pack.size)})` : ""}`, value: c.saved },
    ...(b.busy ? [T(`${b.name} is being copied.`)] : b.here ? [{ type: "toggle", id: "backupbase", label: `Also keep a copy of ${b.name}, which it needs (${size(b.size)})`, value: b.saved }] : []),
    ...(c.saved && !c.busy ? [B("again", "Update the copy of this mod"), T(`The copy doesn't change by itself. Press this after you install a newer version of the mod.${b.saved ? "" : ` On another computer you also need ${b.name}.`}`)] : []),
  ];
}

function gameTabs(g, back) {
  const c = g, tab = (id, title, blocks) => ({ id, title, blocks }), top = back ? [B("home", "‹ Back to games")] : [];
  if (!c.here || !c.ini) return [tab("info", "Game", [...top, ...(c.here || c.busy ? [] : [B("get", "Download from your backup", { main: true }), B("forget", "Remove from backup", { confirm: LAST(c) })]), ...status(), T(about(c)), ...(c.here && problem(c) ? [T(problem(c)), B("modopen", "Open Dolphin's folder")] : [])])];
  const locked = s.info.running ? [T("Dolphin is open. Close it to change something here.")] : [];
  const texturesOn = get(c.ini, "Video_Settings", "HiresTextures") === "True";
  return [
    tab("info", "Game", [...top, ...(!s.info.installed ? setup() : problem(c) ? [] : [B("play", "Play", { main: true })]), B("pin", canPin(c)), ...status(),
      ...(c.mod && problem(c) ? [T(`⚠ ${problem(c)}`)] : []),
      T([c.mod ? `Mod of ${c.mod.base.name} · ${c.region} · ${c.id}` : `${c.kind} · ${c.region} · ${c.id}`, c.mod ? `${c.path}${c.pack ? ` · ${count(c.pack.files, "file")}, ${size(c.pack.size)}` : ""}` : `${c.path} · ${size(c.size)}`].join("\n")),
      ...(c.mod ? modBackup(c) : []),
      ...(s.info.backup && !c.mod ? [c.busy ? T("This game is being copied. You can keep using OpenClient.") : { type: "toggle", id: "backup", label: `Keep a copy in your backup (${size(c.size)})`, value: c.saved }] : [])]),
    tab("saves", "Saves", [
      ...(c.kind === "GameCube" ? [B("import", "Add a downloaded save (.gci)")] : []), ...status(),
      ...(c.saves.length ? [] : [T("No saves yet. They appear here after you save in the game.")]),
      { type: "list", id: "save", items: c.saves.map((x) => ({ id: x.path, title: x.title, subtitle: x.about, more: [{ id: "delete", label: "Delete" }] })) },
      { type: "heading", text: "Save states" }, T("A save state is an exact moment, made in Dolphin with Shift+F1 to F8. It often stops working after an update of Dolphin, so also save in the game itself."),
      { type: "list", id: "state", items: c.states.map((x) => ({ id: x.path, title: x.title, subtitle: x.about, action: "Continue here", more: [{ id: "delete", label: "Delete" }] })) },
      ...(s.info.backup ? [T("Saves and save states are in your backup. You can switch that off in Settings > Backup.")] : [])]),
    tab("settings", "Settings", [...locked, ...status(), T(`These only count for ${c.name}${c.mod ? ` and ${c.mod.base.name}, because Dolphin sees them as the same game` : ""}. The rest you set in Dolphin itself: start it with Launch.`),
      ...padBlocks(c),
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
      return g.here ? work("Starting...", () => start(item)) : work("", async () => { await getGame(g); await loadHome(); });

    case "face": case "ctloff": case "ctlmine": case "ctltheirs": case "ctlundo": return controlsAction(what, name, value);

    case "play": return work("Starting...", () => start(c.path));
    case "pin": return work("", () => togglePin(c));
    case "get": return work("", async () => { await getGame(c); await loadHome(); await loadGame(c.path); });
    case "forget": return work("", async () => { await backup(c, false); s.cur = null; s.view = "home"; });
    case "backup": return work("", async () => { await backup(c, value); await loadGame(c.path); });
    case "backupbase": return work("", async () => { await backup(c.mod.base, value); await loadGame(c.path); });
    case "again": return work("", async () => { await backup(c, true); await loadGame(c.path); });
    case "modopen": return work("", () => call("ui.openFolder", { root: "user", path: MODS }).catch(() => call("ui.openFolder", { root: "user", path: "" })));
    case "pad": return work("", async () => { closed(); await setPad(c, value); c.pad = await loadPad(c); });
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
    case "notes": return work("", async () => { await call("fs.writeText", { root: "user", path: notesPath(c), text: value }); c.notes = value; });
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
