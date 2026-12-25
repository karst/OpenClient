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
  { id: "0100a3d008c5c000", name: "Pokémon Scarlet", word: /scarlet/i, save: "save/scarlet/save_0", off: "mods_violet_off" },
  { id: "01008f6008c5e000", name: "Pokémon Violet", word: /violet/i, save: "save/save_0", off: "mods_scarlet_off" },
];
const FILE = /\.(nsp|xci)$/i;

/** Everything the screen depends on. Change it, then call draw(). */
const s = { busy: "", error: "", note: "", info: {}, local: {}, ini: "", ready: false, found: [], both: [], mods: [], failed: "" };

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

const getIni = (key) => s.ini.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1].trim();
function setIni(key, value) {
  const line = `${key}=${value}`, old = new RegExp(`^${key}=.*$`, "m");
  s.ini = old.test(s.ini) ? s.ini.replace(old, () => line) : `${s.ini}${s.ini && !s.ini.endsWith("\n") ? "\n" : ""}${line}\n`;
}
const names = (key) => (getIni(key) ?? "").split("|").filter(Boolean);
const switchName = (key, name, on) => setIni(key, [...new Set(names(key).filter((n) => n !== name).concat(on ? [name] : []))].join("|"));
const SETTINGS = [
  ["fps60", "Frames per second", [["0", "30, like on the Switch"], ["1", "60"]]],
  ["resolution", "Resolution", [["auto", "Let PokeV-Recomp choose"], ["50%", "50%, the fastest"], ["75%", "75%"], ["1x", "100%"], ["1.5x", "150%"], ["2x", "200%"]]],
  ["fullscreen", "Window", [["1", "Full screen"], ["0", "In a window"]]],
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
    for (const g of s.found) if (!s.local.game || s.local.game === g.id) await bringMods(g);
    return void await call("process.launch", { args: [] });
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
  delete s.local.making;
  if (e && !e.code && !e.signal && s.info.progress) s.ready = true; // it says so itself
  if (s.ready && !e?.code && !e?.signal) { s.failed = ""; s.local.game = g?.id; s.note = `${g?.name} is ready. Press Play.`; }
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
  s.mods = (await list("user", "mods")).filter((f) => f.dir && !/^[._]/.test(f.name)).map((f) => f.name);
  if (s.local.making && !s.info.running) await finish();
  // Also when OpenClient was closed more than once in the meantime.
  else if (!s.ready && !s.info.running && !s.failed && await background()) { s.failed = "busy"; follow(); }
  await findAll();
  await settle();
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
const COMPASS = "Compass only loads a save that was made with Compass. Another save isn't damaged: it works again when you switch Compass off.";

function gameBlocks(g) {
  const need = [["Game", last(g.game)], ["Update", g.update ? last(g.update) : "Not found. Add update 4.0.0 in Ryubing first"], ["DLC", g.dlc.map(last).join(", ") || "None"], ["Mods", g.mods.map((m) => `${m.name}${m.works ? "" : m.romfs ? " (stays off: its code doesn't run here)" : " (can't come along: it only changes code)"}`).join(", ") || "None that are on"]];
  const done = s.ready && (!s.local.game || s.local.game === g.id), other = s.ready && s.local.game && !done;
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
  else if (s.info.running && s.local.making) home.push({ type: "heading", text: "Making your game..." }, T("PokeV-Recomp turns your own copy into a PC program. The first time this takes 10 to 30 minutes. " + (s.info.progress ? "The bar at the top shows how far it is. It can stand still for a while." : "You see nothing happen.") + " Keep OpenClient open, and plug in your Steam Deck or laptop."));
  else if (s.info.running) home.push(T("PokeV-Recomp is open. Your save is shared again when you close it."));
  else if (s.info.os) {
    if (!s.info.installed) home.push(s.info.installing ? T("Installing...") : B("install", "Install PokeV-Recomp"));
    if (s.failed === "busy") home.push({ type: "heading", text: "Still making your game..." }, T("PokeV-Recomp is still busy in the background, from before OpenClient restarted. That's fine. Leave your computer on and awake, and this page says when it's ready."),
      ...(s.far?.share != null ? [{ type: "progress", label: `${s.far.what} · ${Math.floor(s.far.share * 100)}%`, value: s.far.share }] : [T("It hasn't said how far it is for a while. Does this stay for more than half an hour? Then restart your computer and press Launch. It goes on where it was.")]), ...(s.info.left ? [B("again", "Stop it and start again"), T("Is it stuck? The parts that are done stay, so it goes on where it was.")] : []));
    else if (s.failed) home.push({ type: "heading", text: s.failed === "cut" ? "Not finished yet" : s.failed === "keys" ? "Almost there" : "That didn't work" }, T(WHY[s.failed]), ...(s.failed === "keys" && s.found[0] ? [B("where", "Open the folder with my game")] : []), ...(s.why ? [{ type: "log", text: s.why }] : []));
    if (s.ready && s.info.installed) home.push(B("play", "Play"), T("This opens PokeV-Recomp, just like Launch. Press PLAY there. After an update, or with a new mod, it first gets things ready."));
    if (!s.both.length) for (const g of s.latest ?? []) home.push(T(saveLine(g)));
    for (const g of s.both) home.push({ type: "heading", text: `Two different saves of ${g.name}` }, T(`PokeV-Recomp: ${date(g.here)}. Ryubing: ${date(g.there)}. Which one do you want to use in both?`), B(`use:${g.id}:here`, "The one from PokeV-Recomp"), B(`use:${g.id}:there`, "The one from Ryubing"));
    if (!ryu?.here) home.push(T("This module gets everything from Ryubing. First turn on the Ryubing module, and choose your game folder there."));
    else {
      if (!s.found.length) home.push(T("There's no Pokémon Scarlet or Violet in your game folders of Ryubing. Choose the right folder in the Ryubing module."));
      for (const g of s.found) home.push(...gameBlocks(g));
      if (s.found.length && !s.ready && !s.failed) home.push(T("Use the button here, or Launch above. The button \"Set up the game\" in PokeV-Recomp itself doesn't know your files from Ryubing."), T(KEYS));
      home.push(T("Ryubing and PokeV-Recomp use the same save, and it goes in your backup once, with Ryubing."));
    }
    home.push(B("reload", "Look again"));
    if (s.ini) tabs.push({ id: "picture", title: "Picture", blocks: [T("These are for this computer only. Press F1 in the game for all settings."), ...SETTINGS.map(([key, label, all]) => {
      const now = getIni(key) ?? all[0][0];
      return { type: "select", id: `set:${key}`, label, value: now, options: [...all, ...(all.some(([v]) => v === now) ? [] : [[now, now]])].map(([id, title]) => ({ id, title })) };
    })] });
    if (s.mods.length) tabs.push({ id: "mods", title: "Mods", blocks: [{ type: "list", id: "mod", items: s.mods.map((m) => ({ id: m, title: m, on: !names("mods_off").includes(m), onLabel: "On" })) }, T(COMPASS)] });
  }
  openclient.render({ tabs });
}

openclient.on("action", ({ id, item, value }) => {
  const [what, name, more] = id.split(":");
  switch (what) {
    case "install": return work("", () => call("ui.install"));
    case "reload": return work("Looking in Ryubing...", load);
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
    case "use": return work("Copying your save...", () => choose(name, more));
    case "set": return work("", async () => { closed(); s.ini = await read("user", INI); setIni(name, value); await write(INI, s.ini); });
    case "mod": return work("", async () => { closed(); s.ini = await read("user", INI); switchName("mods_off", item, !value); await write(INI, s.ini); });
  }
});
let again = false;
openclient.on("refresh", async () => { if (again) return; again = true; await idle(); again = false; await work("Looking in Ryubing...", load); });
work("Looking in Ryubing...", load);
