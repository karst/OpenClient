// Pokémon Scarlet and Violet as a normal PC program, made by PokeV-Recomp from your own copy of the game.
//
// This module finds your game, update, DLC and mods in Ryubing, and hands the paths to PokeV-Recomp. Both use the same
// save: Ryubing's module keeps a copy per game in OpenClient/saves, and this module uses that one too.
//
// It never downloads games, and it never touches console keys. It can't even see Ryubing's folder with keys: look at
// "paths" in openclient-repo.json. PokeV-Recomp looks for the keys of your own console itself.
//
//   user                  PokeV-Recomp's own folder
//   shared                the copies of your saves, together with Ryubing
//   ryugames, ryumods     what Ryubing knows about your games, and its mods. Only read
//   ryuroms, ryuroms2     the folders with games that you chose in Ryubing. Only read

const call = openclient.call;
const LOCAL = "OpenClient/local.json", INI = "larecomp.ini";
const GAMES = [
  { id: "0100a3d008c5c000", name: "Pokémon Scarlet", word: /scarlet/i, slot: "scarlet", root: "save/scarlet", save: "save/scarlet/save_0", off: "mods_violet_off" },
  { id: "01008f6008c5e000", name: "Pokémon Violet", word: /violet/i, slot: "violet", root: "save", save: "save/save_0", off: "mods_scarlet_off" },
];
const FILE = /\.(nsp|xci)$/i;

/** Everything the screen depends on. Change it, then call draw(). */
const s = { busy: "", error: "", note: "", info: {}, local: {}, ini: "", ready: false, found: [], both: [], mods: [], failed: "", saves: {}, backups: [], edits: new Map(), open: null, team: null };

// ------------------------------------------------------------------ helpers

async function work(text, job) {
  if (s.busy) return;
  s.busy = text || "One moment..."; s.error = ""; s.note = "";
  draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const idle = async () => { while (s.busy) await new Promise((r) => setTimeout(r, 100)); };
const list = async (root, path) => (await call("fs.list", { root, path }).catch(() => null)) ?? [];
const read = (root, path, more = {}) => call("fs.readText", { root, path, ...more }).catch(() => "");
const write = (path, text) => call("fs.writeText", { root: "user", path, text });
const bytes = async (root, path, offset, length) => Uint8Array.from(atob(await call("fs.readBytes", { root, path, offset, length })), (c) => c.charCodeAt(0));
const parse = (text) => { try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return null; } };
const join = (...p) => p.filter(Boolean).join("/");
const last = (path) => path.split(/[\\/]/).pop();
const date = (sec) => new Date(sec * 1000).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** "26 Dec 2026, 00:12, on KARST-PC" */
const saveLine = (g) => `Latest save of ${g.name}: ${date(g.at)}${g.on ? `, on ${g.on}` : ""}.`;
const T = (text) => ({ type: "text", text });
const B = (id, label, more = {}) => ({ type: "button", id, label, ...more });
/** Is this version of PokeV-Recomp 0.<n> or newer? */
const since = (n) => { const m = (s.info.version ?? "").match(/(\d+)\.(\d+)/); return !!m && (+m[1] > 0 || +m[2] >= n); };
const saveLocal = () => write(LOCAL, JSON.stringify(s.local));
const closed = () => { if (s.info.running) throw new Error("Close PokeV-Recomp first."); };

/** What's in a folder: how much, when it last changed, and a text that changes when anything in it does. */
async function look(root, path) {
  const out = { files: 0, time: 0, print: "", main: false }, lines = [];
  const walk = async (rel, depth) => { for (const f of await list(root, join(path, rel))) {
    const at = join(rel, f.name);
    if (f.dir) { if (depth < 6) await walk(at, depth + 1); continue; }
    if (at === "main") out.main = true;
    out.files++; out.time = Math.max(out.time, f.time); lines.push(`${at}|${f.size}|${f.time}`);
  } };
  await walk("", 0);
  out.print = lines.sort().join("\n");
  return out;
}

// ------------------------------------------------------------------ settings, in larecomp.ini: one "name=value" per line

// PokeV-Recomp itself writes "name = value", with spaces.
const getIni = (key) => [...s.ini.matchAll(new RegExp(`^${key}[ \\t]*=(.*)$`, "gm"))].at(-1)?.[1].trim();
function setIni(key, value) {
  const line = `${key} = ${value}`, old = new RegExp(`^${key}[ \\t]*=.*$`, "gm");
  s.ini = old.test(s.ini) ? s.ini.replace(old, () => line) : `${s.ini}${s.ini && !s.ini.endsWith("\n") ? "\n" : ""}${line}\n`;
}
const names = (key) => (getIni(key) ?? "").split("|").filter(Boolean);
const switchName = (key, name, on) => setIni(key, [...new Set(names(key).filter((n) => n !== name).concat(on ? [name] : []))].join("|"));
const onOff = [["0", "Off"], ["1", "On"]], levels = (n, first = 1) => Array.from({ length: n }, (_, i) => [String(i + first), i ? `Level ${i + first}` : first ? "Normal" : "Off"]), auto = [["auto", "Automatic"], ["on", "On"], ["off", "Off"]];
const steps = (all, end = "") => all.map((n) => [String(n), `${n}${end}`]), detail = steps([1, 2, 3, 4, 6, 8, 12, 16], "x").map(([v, t]) => [v, v === "1" ? "Normal" : t]);
/** Heading, and below it: name in larecomp.ini, name on the screen, choices. The first choice also counts when it isn't in the file. */
const SETTINGS = [
  ["Picture", [
    ["resolution", "Resolution", [["auto", "Let PokeV-Recomp choose"], ["25%", "25%"], ["50%", "50%"], ["75%", "75%"], ["1x", "100%"], ["1.5x", "150%"], ["2x", "200%"], ["3x", "300%"], ["4x", "400%"], ["match", "Same as your screen"], ["dynamic", "Changes while you play"]]],
    ["fps60", "Frames per second", [["0", "30, like on the Switch"], ["1", "60"]]], ["fps60_lock", "Keep a steady frame rate", [["1", "On"], ["0", "Off"]]],
    ["fullscreen", "Window", [["0", "In a window"], ["1", "Full screen"]]], ["aspect", "Shape of the picture", [["original", "16:9, like on the Switch"], ["unlocked", "Fill your screen"]]],
    ["present_mode", "Vertical sync", [["mailbox", "Fast"], ["fifo", "Strict"]]], ["operation_mode", "Play as", [["auto", "Automatic"], ["docked", "In the dock (sharper)"], ["handheld", "In your hands (faster)"]]],
    ["upscaler", "Make it sharper by scaling", [["auto", "Automatic"], ["bilinear", "Simple"], ["xess", "XeSS"]]], ["temporal_aa", "Smooth edges over time", [["game", "Like the game"], ["fsr2", "FSR 2"], ["dlaa", "DLAA (NVIDIA RTX)"]]],
    ["antialias", "Smooth edges", [["off", "Off"], ["smaa", "SMAA"]]], ["sharpening", "Sharpening", [["auto", "Automatic"], ["off", "Off"], ["low", "Low"], ["medium", "Medium"], ["high", "High"]]],
    ["dynamic_res", "The game's own changing resolution", [["off", "Off"], ["game", "On"]]], ["hdr", "HDR", onOff], ["show_fps", "Show the frame rate", onOff]]],
  ["Graphics", [
    ["aniso16", "Sharper ground in the distance", onOff], ["tex_hd", "HD textures, if you made them", [["1", "On"], ["0", "Off"]]], ["shadow_resolution", "Shadow detail", levels(4)], ["shadow_sharpness", "Shadow sharpness", levels(4)],
    ["ambient_occlusion", "Soft shadows in corners", levels(4, 0)], ["indirect_light", "Reflected light", levels(4, 0)], ["water_reflections", "Reflections in water", onOff], ["water_depth", "Deeper looking water", onOff], ["water_caustics", "Light patterns under water", onOff], ["water_vivid", "Brighter water", onOff],
    ["bloom", "Glow around lights", steps([100, 0, 25, 50, 75, 150, 200], "%")], ["blur_removal", "Take away blur", onOff]]],
  ["The world", [
    ["world_detail", "Detail in the distance", detail], ["pokemon_detail", "Pokémon in the distance", detail], ["npc_detail", "People in the distance", detail], ["anim_distance", "Smooth movement of Pokémon in the distance", detail], ["people_anim_distance", "Smooth movement of people in the distance", detail]]],
  ["Sound", [["volume", "Volume", steps([100, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 125, 150, 200], "%").map(([v, t]) => [(v / 100).toFixed(2), t])], ["reverb", "Echo", [["1", "On"], ["0", "Off"]]], ["movie_audio", "Sound in films", [["1", "On"], ["0", "Off"]]]]],
  ["Controls", [
    ["prompts", "Buttons on the screen", [["auto", "Automatic"], ["nintendo", "Nintendo"], ["xbox", "Xbox"], ["playstation", "PlayStation"], ["steamdeck", "Steam Deck"], ["keyboard", "Keyboard"]]], ["rumble", "Rumble", [["1", "On"], ["0", "Off"]]], ["rumble_strength", "Rumble strength", steps([100, 25, 50, 75], "%")],
    ["stick_deadzone", "Dead zone of the sticks", steps([15, 0, 5, 10, 20, 25, 30, 40], "%")], ["dpad_move", "Walk with the D-pad", onOff], ["move_360", "Walk in every direction", onOff], ["battle_abxy_position", "Choose attacks by the place of A, B, X and Y", onOff],
    ["mouse_camera", "Mouse turns the camera", [["captured", "Always"], ["hold", "While you hold a button"], ["off", "Never"]]], ["mouse_sens", "Mouse speed", steps([1, 0.25, 0.5, 0.75, 1.5, 2, 3], "x").map(([v, t]) => [Number(v).toFixed(2), t])], ["background_input", "Controller also works when another window is in front", [["1", "On"], ["0", "Off"]]],
    ["ff_speed", "Speed of fast forward", [["2", "Level 3"], ["0", "Level 1"], ["1", "Level 2"], ["3", "Level 4"]]], ["ff_pad_toggle", "Fast forward with a controller", [["1", "Press once"], ["0", "Hold"]]]]],
  ["Game", [
    ["language", "Language", [["auto", "Automatic"], ["en-US", "English"], ["fr", "French"], ["de", "German"], ["es", "Spanish"], ["it", "Italian"], ["ja", "Japanese"], ["ko", "Korean"], ["zh-Hans", "Chinese (Simplified)"], ["zh-Hant", "Chinese (Traditional)"]]], ["units", "Sizes in the Pokédex", [["auto", "Automatic"], ["metric", "Metres and kilograms"], ["imperial", "Feet and pounds"]]]]],
  ["When the picture is wrong", [["gpu_overlap", "Overlap"], ["gpu_dynamic_vertex", "Dynamic vertex"], ["gpu_straight_shaders", "Straight shaders"], ["gpu_robust_access", "Robust access"], ["gpu_texture_prefetch", "Load textures early"], ["gpu_prepare_shaders", "Prepare shaders"]].map((x) => [...x, auto])],
];

// ------------------------------------------------------------------ finding everything in Ryubing

async function filesIn(root, path = "", depth = 0) {
  const out = [];
  for (const f of await list(root, path)) {
    const at = join(path, f.name);
    if (f.dir) { if (depth < 4) out.push(...await filesIn(root, at, depth + 1)); } else if (FILE.test(f.name)) out.push({ root, path: at });
  }
  return out;
}
/** The number of a game is often in the file name. In an .nsp, the names of the files inside can tell it too. */
async function identify(f) {
  const inName = f.path.match(/\[?(0[01][0-9a-f]{14})/i);
  if (inName) return inName[1].toLowerCase();
  if (!/\.nsp$/i.test(f.path)) return "";
  const h = await bytes(f.root, f.path, 0, 16);
  if (String.fromCharCode(...h.subarray(0, 4)) !== "PFS0") return "";
  const v = new DataView(h.buffer), start = 16 + v.getUint32(4, true) * 24, length = v.getUint32(8, true);
  if (length > 1 << 20) return "";
  return new TextDecoder().decode(await bytes(f.root, f.path, start, length)).match(/(0[01][0-9a-f]{14})[0-9a-f]{16}\.tik/i)?.[1].toLowerCase() ?? "";
}
const known = new Map();
/** All texts in a list of Ryubing that are a file with an update or DLC. */
const paths = (x) => (typeof x === "string" ? (FILE.test(x) ? [x] : []) : x && typeof x === "object" ? Object.values(x).flatMap(paths) : []);

async function findMods(id) {
  const out = [], off = (parse(await read("ryugames", `${id}/mods.json`))?.mods ?? []).filter((m) => m.enabled === false).map((m) => m.path.replace(/\\/g, "/"));
  const deeper = async (rel, depth) => {
    const dirs = (await list("ryumods", `${id}${rel}`)).filter((f) => f.dir).map((f) => f.name), romfs = dirs.find((n) => /^romfs$/i.test(n)), exefs = dirs.find((n) => /^exefs$/i.test(n));
    if (rel && (romfs || exefs)) {
      if (off.some((p) => p.endsWith(`/${id}${rel}`))) return;
      const code = !!exefs && (await list("ryumods", `${id}${rel}/${exefs}`)).some((f) => /^(subsdk\d|main)$/i.test(f.name));
      // The same rules for names as PokeV-Recomp has.
      const name = rel.split("/").pop().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[._\s]+|[.\s]+$/g, "") || "mod";
      out.push({ path: `${id}${rel}`, romfs, exefs, code, name, works: !!romfs && (!code || /compass/i.test(rel)) });
    } else if (depth < 3) for (const n of dirs) await deeper(`${rel}/${n}`, depth + 1);
  };
  await deeper("", 0);
  return out;
}

async function findAll() {
  const files = [...await filesIn("ryuroms"), ...await filesIn("ryuroms2")];
  for (const f of files) {
    const key = `${f.root}/${f.path}`;
    if (!known.has(key)) known.set(key, await identify(f).catch(() => ""));
    f.id = known.get(key);
  }
  s.found = [];
  for (const g of GAMES) {
    const mine = files.filter((f) => (f.id ? f.id.slice(0, 12) === g.id.slice(0, 12) : g.word.test(last(f.path)) && /pok.?.?mon/i.test(last(f.path)))), extra = (f) => /\b(update|upd|dlc)\b/i.test(last(f.path));
    const arg = (f) => `{${f.root}}/${f.path}`;
    const game = mine.find((f) => f.id === g.id) ?? mine.find((f) => !f.id && !extra(f));
    if (!game) continue;
    // What Ryubing really uses goes first. It keeps full paths. If the file is in your game folder, we know that it's still there.
    const here = (p) => { const f = files.find((x) => last(x.path) === last(p)); return f ? arg(f) : p; };
    const up = parse(await read("ryugames", `${g.id}/updates.json`));
    const update = typeof up?.selected === "string" && up.selected ? here(up.selected) : mine.filter((f) => f.id.endsWith("800")).map(arg).sort().at(-1) ?? "";
    const dlc = [...new Set([...paths(parse(await read("ryugames", `${g.id}/dlc.json`))).map(here), ...mine.filter((f) => f.id && !f.id.endsWith("000") && !f.id.endsWith("800")).map(arg)])];
    s.found.push({ ...g, game: arg(game), update, dlc, mods: await findMods(g.id) });
  }
}

// ------------------------------------------------------------------ one save for both

const copy = (from, to, keep, title = "") => call("fs.copy", { root: from.root, path: from.path, to, keep, title });
const sharedPath = (g) => `${g.id}/user`;
const up = (g) => copy({ root: "user", path: g.save }, { root: "shared", path: sharedPath(g) }, true);
const down = (g) => copy({ root: "shared", path: sharedPath(g) }, { root: "user", path: g.save }, true);

/** Copies in the direction where something changed. Changed on both sides? Then you choose. */
async function settle() {
  s.both = []; s.latest = [];
  if (s.info.running || !s.info.partners?.ryubing?.here) return;
  const done = (s.local.done ??= {}), before = JSON.stringify(done);
  for (const g of GAMES) {
    const mine = await look("user", g.save), there = await look("shared", sharedPath(g)), was = done[g.id];
    // You chose "New game": the old save stays away here, until the new one is made. Did a newer one come in? Then that one counts.
    if (s.local.fresh?.[g.id] !== undefined) {
      if (!mine.main && there.print === s.local.fresh[g.id]) continue;
      delete s.local.fresh[g.id]; await saveLocal();
    }
    if (!mine.main && !there.main) continue;
    // OpenClient knows which computer made the newest save in Ryubing's folder. Is that one of another game? Then we don't know it.
    const at = Math.max(mine.time, there.time), last = s.info.partners.ryubing.latestSave;
    s.latest.push({ id: g.id, name: g.name, at, on: last?.device && Math.abs(last.time - at) < 3 ? last.device : "" });
    if (mine.print === there.print) done[g.id] = mine.print;
    else if (mine.main && (!there.main || there.print === was)) { await up(g); done[g.id] = mine.print; (s.local.here ??= {})[g.id] = mine.time; }
    else if (there.main && (!mine.main || mine.print === was)) { if (!s.ready) continue; await down(g); done[g.id] = there.print; s.note = `Your newest save of ${g.name} is in PokeV-Recomp now.`; }
    else s.both.push({ ...g, here: mine.time, there: there.time });
  }
  for (const g of s.latest) if (s.local.here?.[g.id] === g.at) g.on ||= "this computer";
  if (JSON.stringify(done) !== before) await saveLocal();
}
async function choose(id, which) {
  closed();
  const g = GAMES.find((x) => x.id === id);
  await (which === "here" ? up(g) : down(g));
  s.local.done[id] = (await look("shared", sharedPath(g))).print; await saveLocal(); await load();
  s.note = "Done. The other save is kept too, in save-backups in OpenClient's folder.";
}

// ------------------------------------------------------------------ your save: the team, the editor and the cheats
//
// PokeV-Recomp comes with a helper that uses PKHeX, the well-known save editor. We ask that one, so nothing here has to
// know how a save works. It checks everything before it writes. It makes no backup, so we always do that first.

/** You chose "New game", and there's no new save yet. */
const isFresh = (g) => !s.saves?.[g.id] && s.local.fresh?.[g.id] !== undefined;
const mine = () => GAMES.filter((g) => s.saves?.[g.id] || isFresh(g));
const current = () => mine().find((g) => g.id === s.pick) ?? mine().find((g) => g.id === s.local.game) ?? mine()[0];
const savePath = (g) => `{user}/${g.save}/main`;
async function helper(tool, args) {
  const r = await call("process.tool", { tool, args }), said = `${r.out}\n${r.err}`;
  if (tool === "cheats") { if (r.code) throw new Error(sentence(said.match(/^error: (.*)$/m)?.[1])); return r.out; }
  const j = parse(r.out.trim().split("\n").at(-1) ?? "");
  if (!j?.ok) throw new Error(sentence(j?.error ?? said.trim().split("\n").at(-1)));
  return j;
}
const sentence = (t) => { const x = (t ?? "").trim().replace(/^edit \d+: /, "") || "The save helper of PokeV-Recomp didn't answer"; return x[0].toUpperCase() + x.slice(1) + (/[.!?]$/.test(x) ? "" : "."); };
const idOf = (x) => (x && typeof x === "object" ? x.id : x);
const keyOf = (p) => `${p.box}:${p.slot}`;

/** The team and the boxes. Only again when the save changed. */
async function loadTeam() {
  const g = current();
  if (!g || !s.saves[g.id] || !s.info.tools || s.info.running) return;
  const print = `${g.id}|${s.saves[g.id]}`;
  if (s.team?.print === print || s.asking === print) return;
  s.asking = print; s.teamError = "";
  try {
    if (!s.icons) {
      const names = new Set((await list("user", "cache/party_icons")).map((f) => f.name)), map = new Map();
      for (const l of (await read("user", "cache/party_icons/species_map.txt")).split("\n")) { const [a, b, c, d, e] = l.trim().split(/\s+/); if (d) map.set(`${a}:${b}`, [c, d, e ?? 0]); }
      if (names.size) s.icons = { names, map };
    }
    const r = await helper("pokemon", ["--save", savePath(g), "--game", g.slot, "--list"]);
    if (s.edits.size && s.team && s.team.print !== print) { s.edits.clear(); s.open = null; s.note = "Your save changed in the meantime, so the changes that you hadn't saved are gone."; }
    s.team = { ...r, print, game: g.id };
    // The names of what they hold. A new version of the helper can know more names.
    if (s.team.pokemon.some((p) => p.heldItem)) { draw(); await catalog().catch(() => {}); }
  } catch (e) { s.team = null; s.teamError = e.message === "untrusted" ? "Start PokeV-Recomp once with Launch. After that your team is here." : e.message; }
  if (s.asking === print) s.asking = "";
  draw();
}
function icon(p) {
  if (!s.icons || p.egg) return null;
  const two = (n) => String(n).padStart(2, "0"), at = s.icons.map.get(`${p.species}:${p.form}`) ?? s.icons.map.get(`${p.species}:0`);
  if (!at) return null;
  const name = (shiny) => `pm${String(at[0]).padStart(4, "0")}_${two(at[1])}_${two(at[2])}_00_${shiny}.png`, is = [p.shiny ? 1 : 0, 0].map(name).find((n) => s.icons.names.has(n));
  return is ? { root: "user", path: `cache/party_icons/${is}` } : null;
}
async function catalog() { if (s.catalog?.of !== s.info.version) s.catalog = { ...await helper("pokemon", ["--catalog"]), of: s.info.version }; }
/** What it holds, once we know the names. */
const holds = (n) => (n.heldItem && s.catalog?.items.find((x) => x.id === idOf(n.heldItem))?.name) || "";
/** How it looks with your changes that aren't saved yet. */
const seen = (p) => s.edits.get(keyOf(p))?.now ?? p;
const tile = (p) => { const n = seen(p); return { id: keyOf(p), title: n.nickname || n.name, subtitle: n.egg ? "Egg" : [`Lv. ${n.level}${s.edits.has(keyOf(p)) ? ", changed" : ""}`, holds(n)].filter(Boolean).join(" · "), badge: n.shiny ? "✨" : "", bad: n.legal === false, on: s.open === keyOf(p), image: icon(n) }; };
const party = () => (s.team?.pokemon ?? []).filter((p) => p.box === -1).sort((a, b) => a.slot - b.slot);

const two = (n) => String(n).padStart(2, "0");
/** The same kind of name as PokeV-Recomp gives its backups, so both can put them back. */
async function backupName(g) {
  const d = new Date(), base = `backup-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`, there = new Set((await list("user", g.root)).map((f) => f.name));
  let name = base;
  for (let i = 2; there.has(name); i++) name = `${base}-${i}`;
  return name;
}
const backup = async (g) => call("fs.copy", { root: "user", path: g.save, to: { root: "user", path: `${g.root}/${await backupName(g)}` }, keep: false, title: "your save" });
/** Before anything changes your save. */
async function safe() {
  closed();
  const g = current();
  if (!g || !s.saves[g.id]) throw new Error("There's no save yet. Play the game first, and save.");
  if (s.both.length) throw new Error("First choose which of your two saves you want to keep, on the first tab.");
  await backup(g);
  return g;
}
/** Your save becomes a backup, so the game starts from the beginning. */
async function newGame() {
  closed();
  await load(); // is it still the newest one?
  const g = current();
  if (!g || !s.saves[g.id]) throw new Error("There's no save yet, so the game already starts from the beginning.");
  if (s.both.length) throw new Error("First choose which of your two saves you want to keep, on the first tab.");
  const old = (await look("shared", sharedPath(g))).print;
  // Remember it before the save goes away. Otherwise the copy that we share with Ryubing comes right back.
  (s.local.done ??= {})[g.id] = old; (s.local.fresh ??= {})[g.id] = old; await saveLocal();
  try { await call("fs.rename", { root: "user", from: g.save, to: `${g.root}/${await backupName(g)}` }); } catch (e) { delete s.local.fresh[g.id]; await saveLocal(); throw e; }
  s.edits.clear(); s.open = null; s.team = null; s.charm = null;
  await load();
  s.note = `Your save is a backup now. Press Launch, and ${g.name} starts from the beginning.`;
}
async function backups(g) {
  return (await list("user", g.root)).filter((f) => f.dir && /^backup-\d{8}-\d{6}/.test(f.name)).map((f) => { const m = f.name.match(/^backup-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/).slice(1).map(Number); return { name: f.name, time: new Date(m[0], m[1] - 1, m[2], m[3], m[4], m[5]).getTime() / 1000 }; }).sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1));
}

// ---- the editor

async function check() {
  if (!s.edits.size) return;
  await call("fs.writeText", { root: "user", path: "OpenClient/edits.json", text: JSON.stringify({ edits: [...s.edits.values()].map(({ box, slot, fingerprint, set }) => ({ box, slot, fingerprint, set })) }) });
  const g = current(), r = await helper("pokemon", ["--save", savePath(g), "--game", g.slot, "--check", "{user}/OpenClient/edits.json"]);
  for (const p of r.pokemon ?? []) { const e = s.edits.get(keyOf(p)); if (e) e.now = p; }
}
async function change(what) {
  const p = s.team.pokemon.find((x) => keyOf(x) === s.open), old = s.edits.get(s.open);
  if (!p) return;
  s.edits.set(s.open, { box: p.box, slot: p.slot, fingerprint: p.fingerprint, now: old?.now ?? p, set: { ...old?.set, ...what } });
  try { await check(); } catch (e) { if (old) s.edits.set(s.open, old); else s.edits.delete(s.open); throw e; }
}
async function saveEdits() {
  closed();
  await check(); // the file can still have a change in it that was refused
  const g = await safe(), n = s.edits.size;
  await helper("pokemon", ["--save", savePath(g), "--game", g.slot, "--apply", "{user}/OpenClient/edits.json"]);
  s.edits.clear(); s.team = null;
  await load();
  s.note = `Saved ${n === 1 ? "your change" : `${n} Pokémon`}. A backup of how it was is on the Saves tab.`;
}
const STAT = ["Atk", "Def", "Spe", "SpA", "SpD"], SIX = ["HP", "Atk", "Def", "SpA", "SpD", "Spe"];
const nature = (n) => { const up = Math.floor(n.id / 5), down = n.id % 5; return { id: String(n.id), title: up === down ? n.name : `${n.name} (+${STAT[up]}, -${STAT[down]})` }; };
/** By what they make higher, then by what they make lower, like PokeV-Recomp does. The ones that change nothing come last. */
const natureOrder = (n) => { const up = Math.floor(n.id / 5), down = n.id % 5, at = [0, 1, 4, 2, 3]; return up === down ? 100 + n.id : at[up] * 10 + at[down]; };
/** What you choose works like a mint: the nature that it was born with stays. Mints that change nothing don't exist, except
 *  Serious (12), so for the other four it has to be born with it. */
const natureOf = (id, born) => ({ statNature: id, nature: Math.floor(id / 5) !== id % 5 || id === 12 ? born : id });
/** The most that one can get: 252, and 510 for all six together. */
const evRoom = (evs, i) => Math.max(0, Math.min(252, 510 - evs.reduce((a, b, j) => (j === i ? a : a + b), 0)));
const choices = (all) => (all ?? []).map((x) => ({ id: String(x.id), title: x.name }));
const pick = (id, label, value, options) => ({ type: "select", id: `edit:${id}`, label, value: String(value ?? ""), options });

function editor(p) {
  const n = seen(p), c = s.catalog, out = [B("close", "Back to all Pokémon")];
  if (s.edits.size) out.push(B("savemons", "Save", { main: true }), B("undo", "Undo this one"));
  out.push({ type: "heading", text: `${n.nickname || n.name}${n.shiny ? " ✨" : ""}` }, { type: "tiles", id: "none", columns: 0, items: [tile(p)] }, T([n.name, `Lv. ${n.level}`, n.trainer && `Trainer: ${n.trainer}`].filter(Boolean).join(" · ")));
  out.push(T(n.unknownOrigin ? `Unknown origin: you met it at Lv. ${n.metLevel}${n.metPlace ? ` in ${n.metPlace}` : ""}, and the normal game doesn't have it there. You probably caught it with a mod. In your own game it works fine. Online play and Pokémon HOME may refuse it.`
    : n.legal === false ? `Not legal: ${(n.issues ?? []).join("\n")}\nThis says that you can't get it like this in the normal game. In your own game it works fine.` : "Legal: you could get it like this in the normal game."));
  if (n.egg) return [...out, T("An egg can't be changed.")];
  if (n.locked) return [...out, T("This one is in a team for an online competition, so it can't be changed.")];
  if (!c) return [...out, T("Getting the lists...")];
  const nat = [...c.natures].sort((a, b) => natureOrder(a) - natureOrder(b)).map(nature), moves = new Map(c.moves.map((m) => [m.id, m])), can = new Set((n.legalMoves ?? []).map(idOf)), now = [0, 1, 2, 3].map((i) => idOf(n.moves?.[i]) || 0);
  const moveList = [{ id: "0", title: "None" }, ...c.moves.filter((m) => m.id && (s.allMoves || can.has(m.id) || now.includes(m.id))).map((m) => ({ id: String(m.id), title: [m.name, typeName(m.type), m.pp && `${m.pp} PP`, !can.has(m.id) && "✗ can't learn it"].filter(Boolean).join(" · ") }))];
  const abilities = (n.abilities ?? []).map((a, i) => ({ id: String(i), title: `${(typeof a === "object" ? a.name : null) ?? c.abilities.find((x) => x.id === idOf(a))?.name ?? idOf(a)}${i === 2 ? " (hidden)" : ""}` }));
  out.push({ type: "input", id: "edit:nickname", label: "Name", value: n.nickname || n.name }, { type: "numbers", id: "edit:level", label: "Level", min: 1, max: 100, items: [{ label: "", value: n.level }] },
    { type: "toggle", id: "edit:shiny", label: "Shiny", value: !!n.shiny }, pick("statNature", "Nature", n.statNature, nat), ...(n.nature !== n.statNature ? [T(`Born as ${c.natures.find((x) => x.id === n.nature)?.name ?? "another one"}, and changed with a mint.`)] : []), pick("abilitySlot", "Ability", n.abilitySlot, abilities),
    pick("heldItem", "Holds", n.heldItem ?? 0, [{ id: "0", title: "Nothing" }, ...choices(c.items).filter((x) => x.id !== "0")]));
  if (n.teraEditable !== false) out.push(pick("teraType", "Tera Type", idOf(n.teraType), choices(c.types)));
  out.push(pick("ball", "Ball", n.ball, choices(c.balls)), { type: "heading", text: "Moves" }, ...now.map((m, i) => pick(`move${i}`, `Move ${i + 1}`, m, moveList)), { type: "toggle", id: "allmoves", label: "Also show moves that it can't learn", value: !!s.allMoves },
    { type: "heading", text: "Numbers" }, { type: "list", id: "stat", items: SIX.map((title, i) => ({ id: String(i), title, subtitle: [`IV ${n.ivs?.[i] ?? 0}`, `EV ${n.evs?.[i] ?? 0}`, n.stats && `now ${n.stats[i]}`, n.baseStats && `base ${n.baseStats[i]}`].filter(Boolean).join(" · "),
      more: [{ id: "iv31", label: "IV 31" }, { id: "iv0", label: "IV 0" }, { id: "evmost", label: "Most EVs" }, { id: "ev0", label: "EVs 0" }] })) }, { type: "numbers", id: "edit:ivs", label: "IVs (0 to 31)", min: 0, max: 31, items: SIX.map((label, i) => ({ label, value: n.ivs?.[i] ?? 0 })) }, B("maxiv", "All IVs to 31"),
    { type: "numbers", id: "edit:evs", label: "EVs (0 to 252)", min: 0, max: 252, items: SIX.map((label, i) => ({ label, value: n.evs?.[i] ?? 0 })) }, T(`${(n.evs ?? []).reduce((a, b) => a + b, 0)} of 510 EVs used.`), B("clearev", "All EVs to 0"));
  if (s.edits.size) out.push(B("savemons", "Save", { main: true }));
  return out;
}
/** One press for one stat. */
async function editStat(i, what) {
  const n = seen(s.team.pokemon.find((x) => keyOf(x) === s.open)), key = what.startsWith("iv") ? "ivs" : "evs", all = [...n[key]];
  all[i] = { iv31: 31, iv0: 0, evmost: evRoom(all, i), ev0: 0 }[what];
  return change({ [key]: all });
}
const typeName = (t) => (typeof t === "string" ? t : s.catalog?.types.find((x) => x.id === t)?.name ?? "");
async function editField(name, value) {
  const p = s.team.pokemon.find((x) => keyOf(x) === s.open), n = seen(p), move = name.match(/^move(\d)$/)?.[1];
  if (move) {
    const all = [0, 1, 2, 3].map((i) => idOf(n.moves?.[i]) || 0); all[move] = Number(value);
    const left = all.filter(Boolean);
    if (new Set(left).size !== left.length) throw new Error("It already knows that move.");
    if (!left.length) throw new Error("It needs at least one move.");
    return change({ moves: [...left, 0, 0, 0, 0].slice(0, 4) });
  }
  if (name === "statNature") return change(natureOf(Number(value), p.nature));
  if (name === "ivs" || name === "evs") return change({ [name]: String(value).split(",").map(Number) });
  return change({ [name]: name === "nickname" ? String(value).trim() : name === "shiny" ? value === true : Number(value) });
}
function pokemonTab(g) {
  if (isFresh(g)) return [...gameChoice(g), T("Your new game has no save yet. Your team is here after you save in the game.")];
  if (s.teamError) return [T(s.teamError)];
  if (!s.team) return [T("Reading your save...")];
  const p = s.open && s.team.pokemon.find((x) => keyOf(x) === s.open);
  if (p) return editor(p);
  const box = s.box ?? 0, per = s.team.slotsPerBox || 30, inBox = new Map(s.team.pokemon.filter((x) => x.box === box).map((x) => [x.slot, x])), count = (b) => s.team.pokemon.filter((x) => x.box === b).length;
  const place = (x) => (x ? tile(x) : {});
  return [...gameChoice(g), ...(s.edits.size ? [B("savemons", "Save", { main: true }), B("undoall", "Undo all changes")] : []), { type: "heading", text: "Your team" }, { type: "tiles", id: "mon", columns: 6, items: Array.from({ length: 6 }, (_, i) => place(party().find((x) => x.slot === i))) },
    { type: "heading", text: "Boxes" }, { type: "select", id: "box", label: "Box", value: String(box), options: Array.from({ length: s.team.boxes || 32 }, (_, i) => ({ id: String(i), title: `${s.team.boxNames?.[i] || `Box ${i + 1}`} (${count(i)})` })) },
    { type: "tiles", id: "mon", columns: 6, items: Array.from({ length: per }, (_, i) => place(inBox.get(i))) }, T("Choose a Pokémon to change it. A red dot means that you couldn't get it like that in the normal game.")];
}
const gameChoice = (g) => (mine().length > 1 ? [{ type: "select", id: "game", label: "Game", value: g.id, options: mine().map((x) => ({ id: x.id, title: x.name })) }] : []);

// ---- cheats

const CHEATS = [
  ["Items", [["master_ball", "Master Balls"], ["gold_bottle_cap", "Gold Bottle Caps", "For Hyper Training"], ]],
  ["Training", [["ability_capsule", "Ability Capsules"], ["ability_patch", "Ability Patches"], ["rare_candy", "Rare Candies"], ["exp_candy_xs", "Exp. Candies XS"], ["exp_candy_s", "Exp. Candies S"], ["exp_candy_m", "Exp. Candies M"], ["exp_candy_l", "Exp. Candies L"], ["exp_candy_xl", "Exp. Candies XL"]]],
  ["TMs", [["all_tms", "All TMs", "At least this many of each"]]],
];
async function cheat(args, note) {
  const g = await safe();
  await helper("cheats", ["--save", savePath(g), "--game", g.slot, ...args]);
  s.charm = null; s.team = null;
  await load();
  s.note = note;
}
async function loadCharm() {
  const g = current(), print = g && `${g.id}|${s.saves[g.id]}`;
  if (!g || !s.saves[g.id] || !s.info.tools || s.info.running || s.charm?.print === print) return;
  const out = await helper("cheats", ["--save", savePath(g), "--game", g.slot, "--query", "shiny_charm"]).catch(() => "");
  s.charm = { print, known: /owned=/.test(out), on: /owned=1/.test(out), off: /can_remove=1/.test(out) };
  draw();
}
/** How many times more shiny Pokémon, for one game. Older versions only have one number for both. */
function shinyRate(g) {
  const on = getIni(`sv_higher_shiny_rate_${g.slot}`) ?? getIni("sv_higher_shiny_rate"), n = Number(getIni(`sv_shiny_rate_${g.slot}`) ?? getIni("sv_shiny_rate") ?? 64);
  return on === "1" && n > 1 ? n : 1;
}
/** The number in the file is not the chance itself, but how many times better it gets than the game's own 1 in 4096. */
function setShinyRate(g, n) {
  // Both games had the same one? Then the other game keeps it.
  const other = GAMES.find((x) => x !== g), theirs = shinyRate(other);
  for (const [x, is] of [[g, n], [other, theirs]]) { setIni(`sv_shiny_rate_${x.slot}`, is); setIni(`sv_higher_shiny_rate_${x.slot}`, is > 1 ? 1 : 0); }
  setIni("sv_shiny_rate", n > 1 ? n : theirs); setIni("sv_higher_shiny_rate", n > 1 || theirs > 1 ? 1 : 0);
}
const ODDS = [[1, "1 in 4096, like in the game"], [2, "1 in 2048"], [4, "1 in 1024"], [8, "1 in 512"], [64, "1 in 64"]];
function cheatsTab(g) {
  const rate = shinyRate(g), odds = ODDS.some(([n]) => n === rate) ? ODDS : [...ODDS, [rate, `${rate} times as often`]];
  return [...gameChoice(g), ...(isFresh(g) ? [T("Your new game has no save yet. First save in the game, then you can add items.")] : []), T("These change your save. OpenClient makes a backup first, which you can put back on the Saves tab. The number is how many you'll have, not how many you get extra."),
    ...CHEATS.flatMap(([title, all]) => [{ type: "heading", text: title }, { type: "list", id: "cheat", items: all.map(([id, title, subtitle]) => ({ id, title, subtitle, more: ["10", "99", "999"].map((n) => ({ id: n, label: n })) })) }]),
    { type: "heading", text: "Shiny Pokémon" }, ...(s.charm?.known ? [{ type: "toggle", id: "charm", label: "Shiny Charm", value: s.charm.on }] : []), ...(s.charm?.on && !s.charm.off ? [T("Your Pokédex is complete, so the Shiny Charm stays.")] : []),
    ...(s.ini ? [{ type: "select", id: `odds:${g.id}`, label: "Chance of a wild shiny", value: String(rate), options: odds.map(([n, title]) => ({ id: String(n), title })) },
      { type: "toggle", id: "ini:sv_tera_raid_shiny", label: "Shiny Pokémon in Tera Raids", value: getIni("sv_tera_raid_shiny") === "1" }, { type: "heading", text: "Other" }, ...(since(27) ? [{ type: "toggle", id: "ini:sv_trade_evo_level", label: "Pokémon that evolve by trading do that at the next level", value: getIni("sv_trade_evo_level") === "1" }, T("Does it need an item for that trade? Then it still has to hold it.")] : []), { type: "toggle", id: "ini:sv_iv_judge", label: "See the IVs in your boxes from the start", value: getIni("sv_iv_judge") === "1" }, T("The Shiny Charm changes your save. The other choices from \"Shiny Pokémon\" down don't, and count from the next time that you start the game.")] : [])];
}

// ------------------------------------------------------------------ setting up

/** How much is in a mod: "2035:699806749". Quick, also for a big one. */
async function weigh(root, m, base) {
  const out = [];
  for (const part of ["romfs", "exefs"]) if (m[part]) { const is = await call("fs.size", { with: [{ root, path: base(part) }] }).catch(() => null); out.push(is?.files ? `${is.files}:${is.size}` : ""); }
  return out.every(Boolean) ? out.join("+") : "";
}
/** Copies the mods that are on in Ryubing, but only the new and changed ones. PokeV-Recomp has one folder with mods for both
 *  games, so they're off for the other one. `all`: also what you took away in PokeV-Recomp yourself. */
async function bringMods(g, all) {
  const had = (s.local.mods ??= {}), before = JSON.stringify(had), names = [];
  for (const m of g.mods.filter((x) => x.romfs)) {
    const there = await weigh("ryumods", m, (part) => `${m.path}/${m[part]}`), here = await weigh("user", m, (part) => `mods/${m.name}/${part}`);
    if (there !== here && (all || had[m.name] !== there)) {
      for (const part of ["romfs", "exefs"]) if (m[part]) await copy({ root: "ryumods", path: `${m.path}/${m[part]}` }, { root: "user", path: `mods/${m.name}/${part}` }, false, m.name);
      names.push(m.name);
      // Only a new one. After that, your own choices stay.
      if (!here) {
        switchName(g.off, m.name, true);
        // PokeV-Recomp can't run the code of every mod. With only half of a mod the screen stays black.
        if (!m.works) switchName("mods_off", m.name, true);
      }
    }
    had[m.name] = there;
  }
  if (names.length) await write(INI, s.ini);
  if (JSON.stringify(had) !== before) await saveLocal();
  return names;
}

/** Is this game ready, without the DLC that you have in Ryubing? */
const lacksDlc = (g) => s.ready && (!s.local.game || s.local.game === g.id) && s.dlc === 0 && g.dlc.length > 0;
async function setUp(id) {
  closed();
  const g = s.found.find((x) => x.id === id);
  if (s.info.os === "windows" && !s.info.osEnv) throw new Error("On Windows this needs OpenClient build 79 or newer. Update it in the settings.");
  if (!s.info.installed) throw new Error("Install PokeV-Recomp first.");
  if (!g.update) throw new Error(`Ryubing has no update for ${g.name}. PokeV-Recomp needs update 4.0.0.`);
  // Only the first time. After that, your own choices stay.
  if (!s.local.chosen) { s.local.chosen = true; const small = isDeck(); setIni("fps60", small ? 0 : 1); setIni("resolution", small ? "auto" : "1x"); setIni("fullscreen", 1); }
  await write(INI, s.ini);
  await bringMods(g, true);
  s.local.adding = lacksDlc(g);
  s.local.making = id; s.failed = ""; await saveLocal();
  // {ryuroms} becomes the full path of that folder. OpenClient fills it in.
  await call("process.launch", { args: ["--prepare", `--game=${g.game}`, `--update=${g.update}`, ...g.dlc.map((d) => `--dlc=${d}`)], progress: true, ...(s.info.os === "windows" ? {} : { log: { root: "user", path: "lasrecomp.log" } }) }).catch(async (e) => { delete s.local.making; await saveLocal(); throw e; });
}
const show = () => call("ui.show", { tab: "play" });
/** The Launch button. Is your game not there yet? Then this makes it first. */
async function play() {
  if (!s.info.running) { s.busy = "Getting your newest save..."; draw(); await call("backup.newest").catch(() => {}); s.busy = ""; } // older builds can't
  await load();
  if (s.info.running) return;
  if (s.ready && !s.both.length) {
    s.busy = "Looking for new mods..."; draw();
    const g = s.found.find((x) => !s.local.game || s.local.game === x.id);
    for (const x of s.found) if (!s.local.game || s.local.game === x.id) await bringMods(x);
    // A new version of PokeV-Recomp makes some parts of your game again. What didn't change stays.
    if (g?.update && s.info.version && s.local.version && s.local.version !== s.info.version) { await setUp(g.id); s.info = await call("system.info"); return; }
    s.local.playing = true; await saveLocal();
    // Straight into the game. Does a mod need something first? Then PokeV-Recomp opens its own screen by itself.
    return void await call("process.launch", { args: ["--play", ...(s.local.game ? ["--game-slot", GAMES.find((x) => x.id === s.local.game).slot] : [])], ...(g ? { title: g.name } : {}) });
  }
  await show();
  // Two games? Then you choose. Is something missing? Then the screen says what.
  const can = s.found.filter((g) => g.update);
  if (s.ready || can.length !== 1) return;
  if (await background()) { s.failed = "busy"; return void follow(); }
  await setUp(can[0].id);
  s.info = await call("system.info");
}
function isDeck() {
  if (s.info.os !== "linux") return false;
  const [a, b] = [screen.width, screen.height].map((x) => Math.round(x * (globalThis.devicePixelRatio || 1))).sort((x, y) => x - y);
  return a === 800 && b === 1280;
}

/** On Linux, PokeV-Recomp writes everything in a file of its own, and nothing to us. Only of this last time: it keeps older ones elsewhere. */
async function ownLog(e) {
  if (!e) return [];
  for (const [dir, name] of [["", "lasrecomp.log"], ["logs", "play.log"]]) {
    const f = (await list("user", dir)).find((x) => x.name === name);
    if (f && f.time >= e.time - e.secs - 10) return (await read("user", join(dir, name), { tail: 6000 })).split("\n");
  }
  return [];
}

/** Is PokeV-Recomp still making your game, from before OpenClient restarted? We can't see that program, but its log still grows. */
async function background() {
  if (s.info.left === false) return null; // OpenClient looked, and it isn't running anymore
  const all = [...(await list("user", "")).filter((f) => f.name === "lasrecomp.log"), ...(await list("user", "logs/sessions")).map((f) => ({ ...f, dir: "logs/sessions" }))]
    .filter((f) => !f.dir || typeof f.dir === "string").filter((f) => f.time > Date.now() / 1000 - 300 && !(!f.dir && s.info.ended && f.time <= s.info.ended.time + 5)).sort((a, b) => b.time - a.time);
  for (const f of all.slice(0, 4)) {
    const text = await read("user", join(f.dir || "", f.name), { tail: 6000 }), now = text.match(/^progress [\d.]+ .*$/gm)?.at(-1)?.match(/^progress ([\d.]+) (.*?)[.\s]*$/);
    if (now && +now[1] < 1 && !/already being compiled|failed|cancelled|not found|not a valid|refus|wrong-input|no game path/i.test(text)) return { share: +now[1], what: now[2] };
  }
  return s.info.left ? { share: null, what: "" } : null;
}
let looking = false;
/** Looks every ten seconds, until your game is there. */
async function follow() {
  if (looking) return;
  looking = true;
  while (s.failed === "busy") {
    s.far = await background().catch(() => null);
    draw();
    await new Promise((r) => setTimeout(r, 10000));
    if (s.failed === "busy" && !s.busy && !s.info.running) await work("", load);
    if (s.ready) { s.failed = ""; s.note = "Your game is ready. Press Launch."; }
  }
  looking = false;
  draw();
}

/** The preparing is over. Did it work? */
async function finish() {
  const g = GAMES.find((x) => x.id === s.local.making), e = s.info.ended;
  const adding = s.local.adding;
  delete s.local.making; delete s.local.adding;
  if (e && !e.code && !e.signal && s.info.progress) s.ready = true; // it says so itself
  if (s.ready && !e?.code && s.info.version) s.local.version = s.info.version;
  if (s.ready && !e?.code && !e?.signal) { s.failed = ""; s.local.game = g?.id; s.note = adding ? "Your DLC is in the game now. Press Launch." : `${g?.name} is ready. Press Launch.`; }
  else {
    const said = (e?.last?.length ? e.last : await ownLog(e)).filter((l) => l.trim()).slice(-14).join("\n");
    // OpenClient forgets how an app ended when it's closed itself. And only build 74 and newer pass on what the app wrote.
    s.failed = /already being compiled/i.test(said) || (!e && await background()) ? "busy" : !e ? "cut" : !e.last && !said ? "old" : s.info.os === "windows" && /filesystem error[^]*No such file or directory/i.test(said) ? "long" : /prod\.keys not found|not a valid prod\.keys/i.test(said) ? "keys" : "other";
    s.why = e ? [said, `It stopped after ${e.secs} seconds${e.signal ? `, with signal ${e.signal}` : e.code ? `, with number ${e.code}` : ""}.`].filter(Boolean).join("\n") : "";
  }
  await saveLocal();
  if (s.failed === "busy") follow();
}

/** On Windows a path can have 259 characters, and PokeV-Recomp makes files with very long names. So there its folder moved up. */
async function moveUp() {
  const old = "share/pokev-recomp";
  if (s.info.os !== "windows" || !s.info.osEnv || s.info.running) return;
  for (const f of await list("user", old)) await call("fs.rename", { root: "user", from: `${old}/${f.name}`, to: f.name }).catch(() => {}); // already there? Then that one counts
}

async function load() {
  s.info = await call("system.info");
  await moveUp();
  s.local = parse(await read("user", LOCAL)) ?? {};
  if (s.info.installed && !(await list("user", "OpenClient")).length) await saveLocal(); // this also makes the folder
  s.ini = await read("user", INI);
  s.ready = false;
  // First it copies your game, and then it makes lasgame out of that. Only with both you can play.
  for (const at of ["extracted", "games/scarlet", "games/violet"]) s.ready ||= (await list("user", `${at}/exefs`)).some((f) => f.name === "main") && (!!s.local.game || (await list("user", at)).some((f) => /^lasgame\.(so|dll)$/.test(f.name)));
  // The game that this module made is in "extracted". Its DLC is next to it, one .bin for each.
  s.dlc = (await list("user", "extracted/exefs")).length ? (await list("user", "extracted/aoc")).filter((f) => /^.+\.bin$/.test(f.name)).length : null;
  s.mods = (await list("user", "mods")).filter((f) => f.dir && !/^[._]/.test(f.name)).map((f) => f.name);
  if (s.local.making && !s.info.running) await finish();
  // Also when OpenClient was closed more than once in the meantime.
  else if (!s.ready && !s.info.running && !s.failed && await background()) { s.failed = "busy"; follow(); }
  await findAll();
  await settle();
  s.saves = {};
  for (const g of GAMES) { const at = await look("user", g.save); if (at.main) s.saves[g.id] = at.print; }
  s.backups = current() ? await backups(current()) : [];
  if (s.ready && s.info.version && !s.local.version) { s.local.version = s.info.version; await saveLocal(); }
  // It stopped right after it started? Then its own screen can tell more.
  s.quick = !!s.local.playing && !s.info.running && !!s.info.ended?.code && s.info.ended.secs < 20 && s.info.ended.how !== "stopped";
  loadTeam().then(loadCharm);
}

// ------------------------------------------------------------------ the screen

const KEYS = "PokeV-Recomp can only open your game with one more file: prod.keys, from your own console. Put it in the same folder as your game, and press Launch again. You do this once on every computer. This module never touches that file.";
const WHY = {
  keys: `One file is missing. ${KEYS}`,
  cut: "OpenClient was closed or updated while your game was being made, so this isn't an error. Press Launch to go on, and keep OpenClient open until it's ready.",
  old: "PokeV-Recomp stopped before your game was ready. To see why, update OpenClient to build 74 or newer, and press Launch again.",
  long: "The path of its folder is too long for Windows. Go to Settings > Stored in, move PokeV-Recomp to a folder with a short name, like C:\\Games, and press Launch again. You add such a folder first in OpenClient's settings, under Storage, with Add a location.",
  other: "PokeV-Recomp stopped before your game was ready. This is what it said:",
};
const COMPASS = "Compass only loads a save that was made with Compass. To start one, choose New game on the Saves tab. Another save isn't damaged: it works again when you switch Compass off.";

function gameBlocks(g) {
  const need = [["Game", last(g.game)], ["Update", g.update ? last(g.update) : "Not found. Add update 4.0.0 in Ryubing first"], ["DLC", g.dlc.map(last).join(", ") || "None"], ["Mods", g.mods.map((m) => `${m.name}${m.works ? "" : m.romfs ? " (stays off: its code doesn't run here)" : " (can't come along: it only changes code)"}`).join(", ") || "None that are on"]];
  const done = s.ready && (!s.local.game || s.local.game === g.id);
  if (done && g.dlc.length) need[2][1] += s.dlc ? " (added)" : " (not in your game yet)";
  const other = s.ready && s.local.game && !done;
  return [{ type: "heading", text: g.name }, { type: "list", id: "files", items: need.map(([title, subtitle]) => ({ id: `${g.id}:${title}`, title, subtitle })) },
    ...(other ? [T("PokeV-Recomp already has your other game. Add this one in PokeV-Recomp itself.")] : [
      ...(g.update ? [B(`setup:${g.id}`, done ? "Set up again" : "Set up")] : []),
      ...(g.mods.some((m) => m.romfs) ? [T("New and changed mods come along from Ryubing by themselves, when you press Launch.")] : []),
      ...(g.mods.some((m) => /compass/i.test(m.name)) ? [T(COMPASS)] : [])])];
}

function draw() {
  const ryu = s.info.partners?.ryubing, home = [], tabs = [{ id: "play", title: "My game", blocks: home }];
  if (s.error) home.push({ type: "text", text: s.error });
  if (s.note) home.push(T(s.note));
  if (s.busy) home.push(T(s.busy));
  if (s.info.os && !s.info.partners) home.push(T("This module needs a newer OpenClient. Update it in the settings."));
  else if (s.info.running && s.local.making && s.local.adding) home.push({ type: "heading", text: "Adding your DLC..." }, T("Your game isn't made again, so this goes quicker. Keep OpenClient open until it's done."));
  else if (s.info.running && s.local.making) home.push({ type: "heading", text: "Making your game..." }, T("PokeV-Recomp turns your own copy into a PC program. The first time this takes 10 to 30 minutes. " + (s.info.progress ? "The bar at the top shows how far it is. It can stand still for a while." : "You see nothing happen.") + " Keep OpenClient open, and plug in your Steam Deck or laptop."));
  else if (s.info.running) home.push(T("PokeV-Recomp is open. Your save is shared again when you close it."));
  else if (s.info.os) {
    if (!s.info.installed) home.push(s.info.installing ? T("Installing...") : B("install", "Install PokeV-Recomp"));
    if (s.failed === "busy") home.push({ type: "heading", text: "Still making your game..." }, T("PokeV-Recomp is still busy in the background, from before OpenClient restarted. That's fine. Leave your computer on and awake, and this page says when it's ready."),
      ...(s.far?.share != null ? [{ type: "progress", label: `${s.far.what} · ${Math.floor(s.far.share * 100)}%`, value: s.far.share }] : [T("It hasn't said how far it is for a while. Does this stay for more than half an hour? Then restart your computer and press Launch. It goes on where it was.")]), ...(s.info.left ? [B("again", "Stop it and start again"), T("Is it stuck? The parts that are done stay, so it goes on where it was.")] : []));
    else if (s.failed) home.push({ type: "heading", text: s.failed === "cut" ? "Not finished yet" : s.failed === "keys" ? "Almost there" : "That didn't work" }, T(WHY[s.failed]), ...(s.failed === "keys" && s.found[0] ? [B("where", "Open the folder with my game")] : []), ...(s.why ? [{ type: "log", text: s.why }] : []));
    if (s.quick) home.push({ type: "heading", text: "The game stopped right away" }, T("Open PokeV-Recomp's own menu once. It says what's wrong, or gets things ready."), B("menu", "Open its own menu"));
    if (s.team && party().length) home.push({ type: "tiles", id: "mon", columns: 6, items: Array.from({ length: 6 }, (_, i) => { const p = party().find((x) => x.slot === i); return p ? { ...tile(p), on: false } : {}; }) });
    if (s.ready && s.info.installed) home.push(B("play", "Play", { main: true }));
    if (s.info.installed && !s.failed) for (const g of s.found.filter((x) => x.update && lacksDlc(x))) home.push(T(`You have DLC of ${g.name} in Ryubing, but it isn't in your game here yet.`), B(`setup:${g.id}`, "Add DLC"));
    for (const g of mine().filter(isFresh)) home.push(T(`${g.name} starts from the beginning the next time that you press Launch. Your old save is a backup, on the Saves tab.`));
    if (s.ready && !s.info.tools) home.push(T("Update OpenClient to see your team, saves, cheats and the Pokémon editor here."));
    if (!s.both.length) for (const g of s.latest ?? []) home.push(T(saveLine(g)));
    for (const g of s.both) home.push({ type: "heading", text: `Two different saves of ${g.name}` }, T(`PokeV-Recomp: ${date(g.here)}. Ryubing: ${date(g.there)}. Which one do you want to use in both?`), B(`use:${g.id}:here`, "The one from PokeV-Recomp"), B(`use:${g.id}:there`, "The one from Ryubing"));
    if (!ryu?.here) home.push(T("This module gets everything from Ryubing. First turn on the Ryubing module, and choose your game folder there."));
    else {
      if (!s.found.length) home.push(T("There's no Pokémon Scarlet or Violet in your game folders of Ryubing. Choose the right folder in the Ryubing module."));
      if (!s.ready || s.failed) for (const g of s.found) home.push(...gameBlocks(g));
      if (s.found.length && !s.ready && !s.failed) home.push(T("Use the button here, or Launch above. The button \"Set up the game\" in PokeV-Recomp itself doesn't know your files from Ryubing."), T(KEYS));
      home.push(T("Ryubing and PokeV-Recomp use the same save, and it goes in your backup once, with Ryubing."));
    }
    home.push(B("reload", "Look again"));
    const g = current();
    if (g && s.info.tools) {
      tabs.push({ id: "saves", title: "Saves", blocks: [...gameChoice(g), ...(s.latest ?? []).filter((x) => x.id === g.id).map((x) => T(saveLine(x))), ...(isFresh(g) ? [T("Your new game has no save yet. Want your old one back? Choose Put back.")] : [B("backup", "Make a backup now")]), B("savefolder", "Open the folder"),
        ...(isFresh(g) ? [] : [B("newgame", "New game", { confirm: `${g.name} then starts from the beginning. Your save isn't deleted: it becomes a backup on this computer, and Put back brings it back. After you save in the new game, Ryubing and your other computers get that one too.` }), T("For a new adventure, or for a mod that needs a new save, like Compass. At the start the game asks if you want to skip the opening. Don't do that with a mod that changes the story: nobody tested that.")]), { type: "heading", text: "Backups" },
        ...(s.backups.length ? [{ type: "list", id: "old", items: s.backups.map((x) => ({ id: x.name, title: date(x.time), subtitle: x.name, more: [{ id: "back", label: "Put back", confirm: "Your save of now becomes a backup first, so you can always go back. This save then also goes to Ryubing and your other computers." }, { id: "delete", label: "Delete" }] })) }] : [T("None yet. OpenClient makes one by itself before a cheat or a changed Pokémon.")])] },
        { id: "pokemon", title: "Pokémon", blocks: pokemonTab(g) }, { id: "cheats", title: "Cheats", blocks: cheatsTab(g) });
    }
    if (s.mods.length) tabs.push({ id: "mods", title: "Mods", blocks: [{ type: "list", id: "mod", items: s.mods.map((m) => ({ id: m, title: m, on: !names("mods_off").includes(m), onLabel: "On" })) }, T(COMPASS)] });
    if (s.ini) tabs.push({ id: "settings", title: "Game settings", blocks: [T("These are for this computer only, and count from the next time that you start the game. In the game, F1 or Minus and Plus together opens all settings, also for the buttons."), ...SETTINGS.flatMap(([title, all]) => [{ type: "heading", text: title }, ...all.map(([key, label, options]) => {
      const now = getIni(key) ?? options[0][0];
      return { type: "select", id: `set:${key}`, label, value: now, options: [...options, ...(options.some(([v]) => v === now) ? [] : [[now, now]])].map(([id, title]) => ({ id, title })) };
    })])] });
    if (s.ready) tabs.push({ id: "files", title: "Files", blocks: [...s.found.flatMap(gameBlocks), B("folder", "Open PokeV-Recomp's folder"), { type: "heading", text: "Only in PokeV-Recomp's own menu" }, T("Making HD textures (under Tools), bringing in a save or fonts from your own Switch (under Games), and choosing your own buttons before you play (under Settings)."), B("menu", "Open its own menu")] });
  }
  // What happened also shows on the other tabs.
  for (const t of tabs.slice(1)) t.blocks.unshift(...[s.error, s.note, s.busy].filter(Boolean).map(T));
  openclient.render({ tabs });
}

openclient.on("action", ({ id, item, value, action }) => {
  const [what, name, more] = id.split(":");
  switch (what) {
    case "install": return work("", () => call("ui.install"));
    case "reload": return work("Looking for a newer save...", async () => { if (!s.info.running) await call("backup.newest").catch(() => {}); await load(); });
    case "setup": return work("Getting everything ready...", async () => { await setUp(name); s.info = await call("system.info"); });
    case "again": return work("Stopping it...", async () => {
      await call("process.stopLeft");
      s.failed = ""; s.far = null; await load();
      if (s.failed || s.ready) return;
      const can = s.found.filter((g) => g.update);
      if (can.length === 1) { await setUp(can[0].id); s.info = await call("system.info"); }
    });
    case "where": return work("", async () => { const [, root, path] = s.found[0].game.match(/^\{(\w+)\}\/(.*)$/); await call("ui.openFolder", { root, path }); });
    case "play": return work("Getting everything ready...", play);
    case "menu": return work("Opening its own menu...", async () => { closed(); s.local.playing = false; await saveLocal(); await call("process.launch", { args: [] }); });
    case "folder": return work("", () => call("ui.openFolder", { root: "user", path: "" }));
    case "savefolder": return work("", () => call("ui.openFolder", { root: "user", path: current().root }));
    case "game": return work("Reading your save...", async () => { s.pick = value; s.open = null; s.edits.clear(); s.team = null; s.charm = null; await load(); });
    case "backup": return work("Making a backup...", async () => { closed(); await backup(current()); s.backups = await backups(current()); s.note = "Done. Your backup is in the list."; });
    case "newgame": return work("Getting your new game ready...", newGame);
    case "old": return action === "back" ? work("Putting your save back...", async () => {
      closed();
      const g = isFresh(current()) ? current() : await safe(); // after "New game" there's nothing to keep first
      await call("fs.copy", { root: "user", path: `${g.root}/${item}`, to: { root: "user", path: g.save }, keep: false, fresh: true, title: "your save" });
      s.edits.clear(); s.open = null; s.team = null; s.charm = null; await load(); s.note = "Your save is back. The one from before is in the list too.";
    }) : work("", async () => { closed(); await call("fs.delete", { root: "user", paths: [`${current().root}/${item}`] }); s.backups = await backups(current()); });
    case "mon": return work("", async () => {
      s.open = item; await call("ui.show", { tab: "pokemon" });
      draw(); await catalog();
    });
    case "none": return;
    case "box": s.box = Number(value); return draw();
    case "close": s.open = null; return draw();
    case "allmoves": s.allMoves = value; return draw();
    case "edit": return work("Checking...", () => editField(name, value));
    case "stat": return work("Checking...", () => editStat(Number(item), action));
    case "odds": return work("", async () => { closed(); s.ini = await read("user", INI); setShinyRate(GAMES.find((x) => x.id === name), Number(value)); await write(INI, s.ini); });
    case "maxiv": return work("Checking...", () => change({ ivs: [31, 31, 31, 31, 31, 31] }));
    case "clearev": return work("Checking...", () => change({ evs: [0, 0, 0, 0, 0, 0] }));
    case "undo": return work("", async () => { s.edits.delete(s.open); await check(); });
    case "undoall": s.edits.clear(); return draw();
    case "savemons": return work("Saving...", saveEdits);
    case "cheat": return work("Changing your save...", () => cheat(["--apply", `${item}:${action}`], `Done: ${action} ${CHEATS.flatMap((c) => c[1]).find((c) => c[0] === item)[1]}.`));
    case "charm": return work("Changing your save...", () => cheat(value ? ["--apply", "shiny_charm"] : ["--remove", "shiny_charm"], value ? "You have the Shiny Charm now." : "The Shiny Charm is gone."));
    case "ini": return work("", async () => { closed(); s.ini = await read("user", INI); setIni(name, value ? "1" : "0"); await write(INI, s.ini); });
    case "use": return work("Copying your save...", () => choose(name, more));
    case "set": return work("", async () => { closed(); s.ini = await read("user", INI); setIni(name, value); await write(INI, s.ini); });
    case "mod": return work("", async () => { closed(); s.ini = await read("user", INI); switchName("mods_off", item, !value); await write(INI, s.ini); });
  }
});
let again = false;
openclient.on("refresh", async () => { if (again) return; again = true; await idle(); again = false; await work("Looking in Ryubing...", load); });
work("Looking in Ryubing...", load);
