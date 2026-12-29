// PrismLauncher inside OpenClient.
//
// This file contains no code from PrismLauncher. It only does what you could do by hand too:
//   - read and write the text files that describe your instances (instance.cfg, mmc-pack.json),
//   - start PrismLauncher with its documented options (--launch, --world, --server, --import),
//   - download mods, packs and worlds from Modrinth and CurseForge into an instance,
//   - let vanillatweaks.net make a pack of the tweaks that you choose.
//
// "openclient" is the bridge that OpenClient gives every module. See docs/side-repos.md in OpenClient.
// Contents: helpers, file formats, instances, versions, content, shops, Vanilla Tweaks, worlds and servers, screens, actions.

const call = openclient.call;
const META = "https://meta.prismlauncher.org/v1", MODRINTH = "https://api.modrinth.com/v2", CURSE = "https://api.curseforge.com/v1";
const LOADERS = {
  fabric: { uid: "net.fabricmc.fabric-loader", name: "Fabric", curse: [4] },
  quilt: { uid: "org.quiltmc.quilt-loader", name: "Quilt", curse: [5, 4] }, // Quilt also runs most Fabric mods
  neoforge: { uid: "net.neoforged", name: "NeoForge", curse: [6] },
  forge: { uid: "net.minecraftforge", name: "Forge", curse: [1] },
};
/** The kinds of things you can add. curse/slug: how CurseForge calls them. */
const KINDS = {
  mods: { title: "Mods", one: "mod", dir: "mods", types: ["jar"], modrinth: "mod", curse: 6, slug: "mc-mods" },
  packs: { title: "Resource packs", one: "resource pack", dir: "resourcepacks", types: ["zip"], modrinth: "resourcepack", curse: 12, slug: "texture-packs" },
  shaders: { title: "Shaders", one: "shader pack", dir: "shaderpacks", types: ["zip"], modrinth: "shader", curse: 6552, slug: "shaders" },
  worlds: { title: "Worlds", one: "world", dir: "saves", curse: 17, slug: "worlds" },
  modpacks: { title: "Modpacks", one: "modpack", modrinth: "modpack", curse: 4471, slug: "modpacks" },
};
const INBOX = ".openclient"; // for modpack files on their way to PrismLauncher; it skips folders like this

/** Everything the screens depend on. Change it, then call draw(). */
const s = {
  info: { running: false, installed: true, backup: false }, keys: {}, busy: "", error: "", note: "",
  view: "home", instances: [], pinned: [], fresh: null,
  cur: null, // the open instance: { key, mods, packs, shaders, worlds, servers, shots, logs, ... }
  shop: null, // what you're browsing: { kind, source, query, hits, more }
  snapshots: false,
};

// ------------------------------------------------------------------ helpers

/** Shows a message while something runs, and the error if it fails. */
async function work(text, job) {
  if (s.busy) return;
  s.busy = text || "One moment..."; s.error = ""; s.note = "";
  draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const say = (text) => { s.busy = text; draw(); };
const json = async (url) => JSON.parse(await call("net.fetch", { url }));
const once = {};
/** Version lists hardly change, so ask for each one only once. */
const cached = (url) => (once[url] ??= json(url).catch((e) => { delete once[url]; throw e; }));
const list = async (root, path) => (await call("fs.list", { root, path }).catch(() => null)) ?? [];
const cleanName = (n) => n.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[. _]+|[. ]+$/g, "").slice(0, 80);
const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.ceil(n / 1e3)} kB`);
const date = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "never");
const hours = (sec) => (sec < 60 ? "not played yet" : sec < 3600 ? `${Math.round(sec / 60)} min played` : `${(sec / 3600).toFixed(1)} hours played`);
const played = (x) => { const t = hours(x.played); return (t[0].toUpperCase() + t.slice(1)) + (x.last ? `, last on ${date(x.last)}` : ""); };
const toBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes) => { let t = ""; for (let i = 0; i < bytes.length; i += 8192) t += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(t); };
async function gunzip(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

// ------------------------------------------------------------------ file formats

/** instance.cfg has lines like name=My Pack. Special characters make the value "quoted\nlike this". */
function readCfg(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0 && !/^\s*[#;]/.test(line)) out[line.slice(0, i).trim()] = unquote(line.slice(i + 1).trim());
  }
  return out;
}
const ESCAPES = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v", 0: "\0" };
function unquote(v) {
  if (v.length > 1 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
  return v.replace(/\\x([0-9a-fA-F]{1,4})|\\(.)/g, (all, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[c] ?? c)).replace(/^@@/, "@");
}
const quote = (v) => (/^[\w./:+-][\w ./:+-]*$/.test(v) && !v.endsWith(" ") ? v : `"${v.replace(/^@/, "@@").replace(/[\\"]/g, "\\$&").replace(/\r?\n/g, "\\n").replace(/\t/g, "\\t")}"`);
/** Changes some lines and leaves all the others exactly as they were. */
function changeCfg(text, changes) {
  const left = { ...changes };
  const lines = text.split(/\r?\n/).map((line) => {
    const k = line.slice(0, Math.max(0, line.indexOf("="))).trim();
    if (!(k in left)) return line;
    const v = left[k];
    delete left[k];
    return `${k}=${quote(String(v))}`;
  });
  let at = lines.findIndex((l) => l.trim() === "[General]") + 1; // new lines go at the top of that section
  if (!at) { lines.unshift("[General]"); at = 1; }
  lines.splice(at, 0, ...Object.entries(left).map(([k, v]) => `${k}=${quote(String(v))}`));
  return lines.join("\n");
}

/** NBT is Minecraft's own file format, for worlds and the server list. Every value has a type number. */
function readNbt(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder();
  let at = 0;
  const take = (n) => (at += n) - n;
  const str = () => { const n = v.getUint16(take(2)), from = take(n); return dec.decode(bytes.subarray(from, from + n)); };
  const many = (n, f) => Array.from({ length: n }, f);
  const value = (t) => {
    switch (t) {
      case 1: return v.getInt8(take(1));
      case 2: return v.getInt16(take(2));
      case 3: return v.getInt32(take(4));
      case 4: return v.getBigInt64(take(8));
      case 5: return v.getFloat32(take(4));
      case 6: return v.getFloat64(take(8));
      case 7: { const n = v.getInt32(take(4)), from = take(n); return bytes.slice(from, from + n); }
      case 8: return str();
      case 9: { const of = v.getUint8(take(1)); return { of, items: many(v.getInt32(take(4)), () => value(of)) }; }
      case 10: { const m = new Map(); for (let k; (k = v.getUint8(take(1)));) { const name = str(); m.set(name, { t: k, v: value(k) }); } return m; }
      case 11: return many(v.getInt32(take(4)), () => v.getInt32(take(4)));
      case 12: return many(v.getInt32(take(4)), () => v.getBigInt64(take(8)));
      default: throw new Error("This file is damaged, or in a format I don't know.");
    }
  };
  const t = v.getUint8(take(1)), name = str();
  return { t, name, v: value(t) };
}
function writeNbt(root) {
  const out = [], enc = new TextEncoder();
  const num = (n, set) => (x) => { const b = new Uint8Array(n); new DataView(b.buffer)[set](0, x); out.push(...b); };
  const [i8, i16, i32, i64, f32, f64] = [num(1, "setInt8"), num(2, "setInt16"), num(4, "setInt32"), num(8, "setBigInt64"), num(4, "setFloat32"), num(8, "setFloat64")];
  const str = (x) => { const b = enc.encode(x); i16(b.length); for (const c of b) out.push(c); };
  const value = (t, x) => {
    if (t === 7) { i32(x.length); for (const b of x) out.push(b); }
    else if (t === 8) str(x);
    else if (t === 9) { i8(x.of); i32(x.items.length); for (const e of x.items) value(x.of, e); }
    else if (t === 10) { for (const [k, e] of x) { i8(e.t); str(k); value(e.t, e.v); } i8(0); }
    else if (t === 11 || t === 12) { i32(x.length); for (const e of x) (t === 11 ? i32 : i64)(e); }
    else [null, i8, i16, i32, i64, f32, f64][t](x);
  };
  i8(root.t); str(root.name); value(root.t, root.v);
  return Uint8Array.from(out);
}

/** The small file that PrismLauncher (and packwiz) keeps next to every mod: what is it, and where is it from? */
function readIndex(text, slug) {
  const get = (k) => { const m = text.match(new RegExp(`^\\s*${k}\\s*=\\s*(?:'([^']*)'|"((?:[^"\\\\]|\\\\.)*)"|(\\d+))\\s*$`, "m")); return m ? m[1] ?? m[3] ?? unquote(m[2]) : ""; };
  const curse = get("project-id");
  return {
    slug, file: get("filename"), name: get("name"), url: get("url"), format: get("hash-format"), hash: get("hash"), number: get("x-prismlauncher-version-number"),
    source: curse ? "curseforge" : get("mod-id") ? "modrinth" : "", project: curse || get("mod-id"), version: curse ? get("file-id") : get("version"),
  };
}
function writeIndex(f) {
  const q = (x) => JSON.stringify(String(x ?? "")), curse = f.source === "curseforge";
  return [
    `filename = ${q(f.file)}`, `name = ${q(f.name)}`, `side = 'both'`, `x-prismlauncher-version-number = ${q(f.number)}`, "",
    "[download]", `hash = ${q(f.hash)}`, `hash-format = ${q(f.format)}`, `mode = '${curse ? "metadata:curseforge" : "url"}'`, `url = ${q(curse ? "" : f.url)}`, "",
    ...(curse ? ["[update.curseforge]", `file-id = ${Number(f.version)}`, `project-id = ${Number(f.project)}`] : ["[update.modrinth]", `mod-id = ${q(f.project)}`, `version = ${q(f.version)}`]), "",
  ].join("\n");
}

// ------------------------------------------------------------------ instances

const loaderName = (x) => [x.loader && LOADERS[x.loader].name, x.version].filter(Boolean).join(" ");

async function readInstance(root, id) {
  try {
    const cfg = readCfg(await call("fs.readText", { root, path: `${id}/instance.cfg` }));
    const x = { root, id, key: `${root}/${id}`, cfg, name: cfg.name || id, played: Number(cfg.totalTimePlayed) || 0, last: Number(cfg.lastLaunchTime) || 0, version: "", loader: "", loaderVersion: "" };
    try {
      for (const c of JSON.parse(await call("fs.readText", { root, path: `${id}/mmc-pack.json` })).components ?? []) {
        if (c.uid === "net.minecraft") x.version = c.version ?? "";
        const l = Object.keys(LOADERS).find((k) => LOADERS[k].uid === c.uid);
        if (l) [x.loader, x.loaderVersion] = [l, c.version ?? ""];
      }
    } catch {} // an instance that was never started may not have this file yet
    x.dir = `${id}/${(await list(root, id)).some((f) => f.dir && f.name === "minecraft") ? "minecraft" : ".minecraft"}`;
    return x;
  } catch { return null; } // a folder without instance.cfg isn't an instance
}

async function loadHome() {
  [s.info, s.keys] = [await call("system.info"), await call("secrets.list")];
  const found = [];
  for (const root of ["instances", "other"]) {
    for (const f of await list(root, "")) if (f.dir && !/^[._]/.test(f.name)) { const x = await readInstance(root, f.name); if (x) found.push(x); }
  }
  // Is OpenClient's PrismLauncher using the usual folder? Then both names lead to the same instances.
  const own = new Set(found.filter((x) => x.root === "instances").map((x) => `${x.id}|${x.played}|${x.last}`));
  s.instances = found.filter((x) => x.root === "instances" || !own.has(`${x.id}|${x.played}|${x.last}`)).sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  s.pinned = await call("library.pins", { ids: s.instances.map((i) => i.key) });
}

/** Loads everything of one instance. `part`: only that part, after a small change. */
async function loadInstance(key, part) {
  const [root, id] = [key.slice(0, key.indexOf("/")), key.slice(key.indexOf("/") + 1)];
  const x = await readInstance(root, id);
  if (!x) { s.cur = null; if (s.view === "instance") s.view = "home"; throw new Error("That instance is gone."); }
  const c = (s.cur = { ...(s.cur?.key === key ? s.cur : { updates: {}, log: "", logText: "" }), ...x });
  if (c.want?.from !== `${x.version}|${x.loader}|${x.loaderVersion}`) c.want = { from: `${x.version}|${x.loader}|${x.loaderVersion}`, version: x.version, loader: x.loader, loaderVersion: x.loaderVersion };
  const need = (p) => !part || part === p;
  for (const k of ["mods", "packs", "shaders"]) if (need(k)) c[k] = await loadContent(c, k);
  if (need("worlds")) c.worlds = await loadWorlds(c);
  if (need("servers")) c.servers = await loadServers(c);
  if (need("shots")) c.shots = (await list(root, `${c.dir}/screenshots`)).filter((f) => /\.(png|jpe?g)$/i.test(f.name)).sort((a, b) => b.time - a.time);
  if (need("logs")) {
    const of = async (d, re) => (await list(root, `${c.dir}/${d}`)).filter((f) => !f.dir && re.test(f.name)).map((f) => ({ path: `${c.dir}/${d}/${f.name}`, name: d === "logs" ? f.name : `Crash: ${f.name}`, time: f.time }));
    c.logs = [...await of("logs", /\.log(\.gz)?$/), ...await of("crash-reports", /\.txt$/)].sort((a, b) => b.time - a.time);
    if (!c.logs.some((l) => l.path === c.log)) c.log = c.logs.find((l) => l.name === "latest.log")?.path ?? c.logs[0]?.path ?? "";
    c.logText = c.log ? await readLog(c) : "";
  }
  // After the version changed too ("cfg"): Vanilla Tweaks has a list per version.
  if (!part || part === "cfg") await loadTweaks(c);
}

async function readLog(c) {
  if (!c.log.endsWith(".gz")) return call("fs.readText", { root: c.root, path: c.log, tail: 300000 });
  return new TextDecoder().decode(await gunzip(toBytes(await call("fs.readBytes", { root: c.root, path: c.log })))).slice(-300000);
}

/** PrismLauncher keeps settings in memory and would write its own over ours. */
function closedFirst() {
  if (s.info.running) throw new Error("Close PrismLauncher and the game first. Otherwise it overwrites this change.");
}
async function saveCfg(c, changes) {
  s.info = await call("system.info");
  closedFirst();
  const path = `${c.id}/instance.cfg`;
  await call("fs.writeText", { root: c.root, path, text: changeCfg(await call("fs.readText", { root: c.root, path }), changes) });
  await loadInstance(c.key, "cfg");
}

function startArgs(i, ...more) {
  // Instances of another PrismLauncher on this computer need to be told where they live.
  return [...(i.root === "other" ? ["--dir", "{other}/.."] : []), "--launch", i.id, ...more];
}
async function start(i, ...more) {
  await turnOnTweaks(i).catch(() => {}); // never a reason not to play
  return call("process.launch", { args: startArgs(i, ...more), title: i.name, artwork: "Minecraft" });
}

async function togglePin(key) {
  const i = s.instances.find((x) => x.key === key);
  if (s.pinned.includes(key)) await call("library.unpin", { id: key });
  else await call("library.pin", { id: key, title: i.name, subtitle: `Minecraft ${loaderName(i)}, in PrismLauncher`, artwork: "Minecraft", args: startArgs(i) });
  s.pinned = await call("library.pins", { ids: s.instances.map((x) => x.key) });
}

// ------------------------------------------------------------------ versions

const versionsOf = async (uid) => (await cached(`${META}/${uid}/index.json`)).versions;
/** Loader versions that work with this Minecraft version, newest first. */
async function loaderVersions(loader, version) {
  if (!loader) return [];
  return (await versionsOf(LOADERS[loader].uid)).filter((v) => { const mc = v.requires?.find((r) => r.uid === "net.minecraft"); return !mc?.equals || mc.equals === version; });
}
/** Keeps a choice of version and loader valid. Used for new instances and for changing one. */
async function settle(w) {
  s.minecraft = (await versionsOf("net.minecraft")).map((v) => ({ id: v.version, type: v.type, good: v.recommended }));
  w.version ||= s.minecraft.find((v) => v.type === "release")?.id ?? "";
  w.versions = await loaderVersions(w.loader, w.version);
  if (w.loader && !w.versions.some((v) => v.version === w.loaderVersion)) w.loaderVersion = (w.versions.find((v) => v.recommended) ?? w.versions[0])?.version ?? "";
  if (!w.loader) w.loaderVersion = "";
}
const components = (w) => [{ important: true, uid: "net.minecraft", version: w.version }, ...(w.loader ? [{ uid: LOADERS[w.loader].uid, version: w.loaderVersion }] : [])];
function checkWant(w) {
  if (w.loader && !w.loaderVersion) throw new Error(`${LOADERS[w.loader].name} doesn't exist for Minecraft ${w.version} yet. Choose another version or loader.`);
}

async function create() {
  const f = s.fresh, name = f.name.trim() || `Minecraft ${loaderName(f)}`;
  checkWant(f);
  const taken = new Set((await list("instances", "")).map((x) => x.name.toLowerCase())), base = cleanName(name) || "Minecraft";
  let id = base;
  for (let n = 2; taken.has(id.toLowerCase()); n++) id = `${base} (${n})`;
  // The same two files that PrismLauncher itself starts with. It works out the rest on the first launch.
  await call("fs.writeText", { root: "instances", path: `${id}/mmc-pack.json`, text: JSON.stringify({ components: components(f), formatVersion: 1 }, null, 4) });
  await call("fs.writeText", { root: "instances", path: `${id}/instance.cfg`, text: changeCfg("[General]\nConfigVersion=1.2\nInstanceType=OneSix\niconKey=default\n", { name }) });
  s.fresh = null;
  await loadHome();
  await openInstance(`instances/${id}`);
  s.note = `${name} is ready. Add mods first, or press Play. The first start takes a while, because PrismLauncher then downloads the game.`;
}

async function changeVersion(c) {
  s.info = await call("system.info");
  closedFirst();
  checkWant(c.want);
  const path = `${c.id}/mmc-pack.json`, all = Object.values(LOADERS).map((l) => l.uid);
  const pack = JSON.parse(await call("fs.readText", { root: c.root, path }).catch(() => '{"formatVersion":1}'));
  // Parts that only belonged to the old version go; anything you added yourself stays. PrismLauncher fills in the rest.
  const keep = (pack.components ?? []).filter((x) => !x.dependencyOnly && x.uid !== "net.minecraft" && !all.includes(x.uid) && !/^(net\.fabricmc\.intermediary|org\.quiltmc\.hashed|org\.lwjgl3?)$/.test(x.uid));
  await call("fs.writeText", { root: c.root, path, text: JSON.stringify({ ...pack, components: [...components(c.want), ...keep] }, null, 4) });
  c.updates = {};
  await loadInstance(c.key, "cfg");
  s.note = `This instance now uses ${loaderName(s.cur)}.${s.cur.mods.length ? " Your mods may need another version: use Check for updates in the Mods tab." : ""}`;
}

// ------------------------------------------------------------------ mods, resource packs and shaders

async function loadContent(c, kind) {
  const base = `${c.dir}/${KINDS[kind].dir}`, index = [];
  for (const f of await list(c.root, `${base}/.index`)) {
    if (f.name.endsWith(".pw.toml")) index.push(readIndex(await call("fs.readText", { root: c.root, path: `${base}/.index/${f.name}` }), f.name));
  }
  const re = kind === "mods" ? /\.(jar|litemod)(\.disabled)?$/i : /\.zip(\.disabled)?$/i;
  const files = (await list(c.root, base)).filter((f) => re.test(f.name) || (f.dir && kind !== "mods" && f.name !== ".index"));
  const items = files.map((f) => {
    const plain = f.name.replace(/\.disabled$/, ""), from = index.find((x) => x.file === plain);
    return { file: f.name, plain, on: plain === f.name, dir: f.dir, size: f.size, from, tweaks: kind === "packs" && plain === TWEAK_FILE, name: from?.name || plain.replace(/\.(jar|zip|litemod)$/i, "") };
  }).sort((a, b) => a.name.localeCompare(b.name));
  // After restoring a backup, the lists are there but the files aren't. They can be downloaded again.
  items.missing = c.root === "instances" ? index.filter((x) => x.file && !items.some((i) => i.plain === x.file)) : [];
  return items;
}

const place = (c, kind, file) => `${c.dir}/${KINDS[kind].dir}/${file}`;

/** Saves a found file in the instance, with PrismLauncher's own note next to it. */
async function put(c, kind, f, old) {
  const file = f.file.replace(/[\\/:*?"<>|]/g, "_");
  await call("fs.download", {
    url: f.url, root: c.root, path: place(c, kind, file), ...(f.hash ? { [f.format]: f.hash } : {}),
    ...(old && old.plain !== file ? { replaces: place(c, kind, old.file) } : {}),
    ref: { name: f.name, source: f.source, project: f.project, version: f.version },
  });
  const slug = old?.from?.slug ?? `${(f.slug || cleanName(f.name)).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-")}.pw.toml`;
  await call("fs.writeText", { root: c.root, path: place(c, kind, `.index/${slug}`), text: writeIndex({ ...f, file }) });
}

/** OpenClient asks for your OK and shows where it comes from. Older versions don't have this yet. */
const installApp = () => call("ui.install").catch(() => { throw new Error("Press Install at the top of PrismLauncher's own page."); });

/** Installs something plus what it needs. Skips what's already there. Returns the names of everything it installed. */
async function install(c, kind, source, id, done = new Set()) {
  if (done.has(`${source}${id}`)) return [];
  done.add(`${source}${id}`);
  const f = await SHOPS[source].newest(id, kind, c);
  if (!f) throw new Error(kind === "mods" ? `There is no version of this for ${loaderName(c)}.` : "There is nothing to download here.");
  if (!f.url) throw new Error(`The maker of ${f.name} only allows downloads through CurseForge itself. Use Page to get it there, and then "Add a downloaded file".`);
  await put(c, kind, f, c[kind].find((i) => i.from?.project === String(id)));
  const names = [f.name];
  for (const need of kind === "mods" ? f.needs : []) if (!c.mods.some((i) => i.from?.project === need)) { say(`Also getting what ${f.name} needs...`); names.push(...await install(c, kind, source, need, done)); }
  return names;
}

async function getMissing(c, kind) {
  const manual = [];
  for (const x of c[kind].missing) {
    let f = x.url ? { ...x } : null;
    if (x.source === "curseforge" && s.keys.curseforge) f = await SHOPS.curseforge.exact(x.project, x.version).catch(() => null);
    if (!f?.url || !/^https:\/\/(cdn\.modrinth\.com|(edge|mediafilez)\.forgecdn\.net)\//.test(f.url)) { manual.push(x.name || x.file); continue; }
    say(`Downloading ${x.name}...`);
    await call("fs.download", { url: f.url, root: c.root, path: place(c, kind, x.file), ...(["sha1", "sha256", "sha512"].includes(f.format) && f.hash ? { [f.format]: f.hash } : {}), ref: { name: x.name, source: x.source, project: x.project, version: x.version } });
  }
  await loadInstance(c.key, kind);
  if (manual.length) throw new Error(`I couldn't download these: ${manual.join(", ")}.${s.keys.curseforge ? "" : " If they're from CurseForge, fill in your key in the Browse part."}`);
}

async function checkUpdates(c, kind) {
  const known = c[kind].filter((i) => i.from?.source && (i.from.source === "modrinth" || s.keys.curseforge));
  let n = 0;
  for (const i of known) {
    say(`Checking ${++n} of ${known.length}: ${i.name}`);
    const f = await SHOPS[i.from.source].newest(i.from.project, kind, c).catch(() => null);
    if (f?.url && f.version !== i.from.version) c.updates[`${kind}/${i.plain}`] = f; else delete c.updates[`${kind}/${i.plain}`];
  }
  const found = Object.keys(c.updates).filter((k) => k.startsWith(`${kind}/`)).length;
  s.note = found ? `${found} can be updated.` : known.length ? "Everything is up to date." : "I don't know where these came from, so I can't check them.";
}
async function update(c, kind, items) {
  for (const i of items) {
    const key = `${kind}/${i.plain}`;
    say(`Updating ${i.name}...`);
    await put(c, kind, c.updates[key], i);
    delete c.updates[key];
  }
  await loadInstance(c.key, kind);
}

// ------------------------------------------------------------------ Modrinth and CurseForge

const PAGE = 30;
const SHOPS = {
  modrinth: {
    name: "Modrinth", ready: () => true,
    page: (kind, id) => `https://modrinth.com/${KINDS[kind].modrinth}/${encodeURIComponent(id)}`,
    async search(kind, c, query, offset) {
      const facets = [[`project_type:${KINDS[kind].modrinth}`]];
      if (c && kind === "mods") { facets.push([`versions:${c.version}`]); if (c.loader) facets.push(c.loader === "quilt" ? ["categories:quilt", "categories:fabric"] : [`categories:${c.loader}`]); }
      const r = await json(`${MODRINTH}/search?${new URLSearchParams({ query, facets: JSON.stringify(facets), index: query ? "relevance" : "downloads", limit: PAGE, offset })}`);
      return { more: offset + PAGE < r.total_hits, hits: r.hits.map((h) => ({ id: h.project_id, title: h.title, about: h.description, by: h.author, downloads: h.downloads, icon: h.icon_url })) };
    },
    async newest(id, kind, c) {
      const get = (q) => json(`${MODRINTH}/project/${encodeURIComponent(id)}/version?${new URLSearchParams(q)}`);
      let all;
      if (kind === "mods") all = await get({ game_versions: JSON.stringify([c.version]), ...(c.loader ? { loaders: JSON.stringify(c.loader === "quilt" ? ["quilt", "fabric"] : [c.loader]) } : {}) });
      // Packs often work in other versions too, so then the newest is better than nothing.
      else { all = c ? await get({ game_versions: JSON.stringify([c.version]) }) : []; if (!all.length) all = await get({}); }
      const v = all.find((x) => x.version_type === "release") ?? all[0], file = v?.files.find((f) => f.primary) ?? v?.files[0];
      return file && { source: "modrinth", project: v.project_id ?? id, version: v.id, number: v.version_number, name: (await this.about(id)).title, slug: (await this.about(id)).slug, file: file.filename, url: file.url, format: "sha512", hash: file.hashes.sha512, needs: (v.dependencies ?? []).filter((d) => d.dependency_type === "required" && d.project_id).map((d) => d.project_id) };
    },
    about: (id) => cached(`${MODRINTH}/project/${encodeURIComponent(id)}`),
  },
  // CurseForge's rules ask not to store what its data service sends, so nothing here is kept after use.
  curseforge: {
    name: "CurseForge", ready: () => s.keys.curseforge,
    page: (kind, id, hit) => hit?.page ?? `https://www.curseforge.com/minecraft/${KINDS[kind].slug}`,
    async search(kind, c, query, offset) {
      const q = { gameId: 432, classId: KINDS[kind].curse, sortField: query ? 1 : 2, sortOrder: "desc", pageSize: PAGE, index: offset, ...(query ? { searchFilter: query } : {}) };
      if (c && kind === "mods") { q.gameVersion = c.version; if (c.loader) q.modLoaderType = LOADERS[c.loader].curse.at(-1); }
      const r = await curseJson(`${CURSE}/mods/search?${new URLSearchParams(q)}`);
      return { more: offset + PAGE < r.pagination.totalCount, hits: r.data.map((m) => ({ id: String(m.id), title: m.name, about: m.summary, by: m.authors?.[0]?.name, downloads: m.downloadCount, icon: m.logo?.thumbnailUrl, page: m.links?.websiteUrl, blocked: m.allowModDistribution === false })) };
    },
    async newest(id, kind, c) {
      const get = async (q) => (await curseJson(`${CURSE}/mods/${Number(id)}/files?${new URLSearchParams({ pageSize: 50, ...q })}`)).data;
      let all = [];
      if (kind === "mods") for (const l of c.loader ? LOADERS[c.loader].curse : [0]) { all = await get({ gameVersion: c.version, ...(l ? { modLoaderType: l } : {}) }); if (all.length) break; }
      else { if (c && kind !== "worlds") all = await get({ gameVersion: c.version }); if (!all.length) all = await get({}); }
      all.sort((a, b) => (a.releaseType === 1 ? 0 : 1) - (b.releaseType === 1 ? 0 : 1) || b.fileDate.localeCompare(a.fileDate));
      return all[0] && this.file(all[0], id);
    },
    async exact(id, file) { return this.file((await curseJson(`${CURSE}/mods/${Number(id)}/files/${Number(file)}`)).data, id); },
    async file(f, id) {
      const m = (await curseJson(`${CURSE}/mods/${Number(id)}`)).data;
      return { source: "curseforge", project: String(id), version: String(f.id), number: f.displayName, name: m.name, slug: m.slug, file: f.fileName, url: f.downloadUrl ? encodeURI(decodeURI(f.downloadUrl)) : "", format: "sha1", hash: f.hashes?.find((h) => h.algo === 1)?.value ?? "", needs: (f.dependencies ?? []).filter((d) => d.relationType === 3).map((d) => String(d.modId)) };
    },
  },
};

/** CurseForge answers 403 to a key it doesn't accept, which says little to a person. */
const curseJson = (url) => json(url).then((r) => { s.refused = false; return r; }, (e) => {
  if (!/error 40[13]\b/.test(e.message ?? e)) throw e;
  s.refused = true;
  throw new Error("CurseForge doesn't accept your key. Remove it below and paste it again. If that doesn't help, check at console.curseforge.com that the key is active, or make a new one there.");
});

const openShop = (kind) => { s.shop = { kind, source: KINDS[kind].modrinth ? "modrinth" : "curseforge", query: "", hits: [], more: false }; return search(); };
async function search(add = false) {
  const b = s.shop;
  if (!SHOPS[b.source].ready()) { b.hits = []; b.more = false; return; }
  if (!add) { b.hits = []; b.more = false; }
  const r = await SHOPS[b.source].search(b.kind, b.kind === "modpacks" ? null : s.cur, b.query, add ? b.hits.length : 0);
  b.hits = add ? [...b.hits, ...r.hits] : r.hits;
  b.more = r.more;
}

async function getHit(id) {
  const { kind, source, hits } = s.shop, hit = hits.find((h) => h.id === id);
  if (kind === "modpacks") {
    const f = await SHOPS[source].newest(id, kind, null);
    if (!f?.url) throw new Error(`The maker of ${hit.title} only allows downloads through CurseForge itself. Use Page to get it there, and then "Add a downloaded file".`);
    if (source === "modrinth") return importPack(f.url);
    const [path] = await call("fs.download", { url: f.url, root: "instances", path: `${INBOX}/modpack.zip`, ...(f.hash ? { sha1: f.hash } : {}), ref: { temporary: true } });
    return importPack(`{instances}/${path}`);
  }
  const c = s.cur;
  let along = []; // what came along, because this needs it
  if (kind === "worlds") {
    const f = await SHOPS[source].newest(id, kind, c);
    if (!f?.url) throw new Error(`The maker of ${hit.title} only allows downloads through CurseForge itself. Use Page to get it there, and then "Add a downloaded file".`);
    await call("fs.download", { url: f.url, root: c.root, path: `${c.dir}/saves`, folder_with: "level.dat", ...(f.hash ? { sha1: f.hash } : {}) });
  } else along = (await install(c, kind, source, id)).slice(1);
  await loadInstance(c.key, kind);
  s.note = `${hit.title} is added.`;
  if (!along.length) return;
  s.note += ` It needs ${along.length === 1 ? "this, so it was" : "these, so they were"} installed too: ${along.join(", ")}.`;
  await call("ui.notify", { text: s.note }).catch(() => {}); // older versions of OpenClient only show it on the page
}
async function importPack(from) {
  if (await call("process.launch", { args: ["--import", from] }) === false) return;
  s.note = "PrismLauncher now shows a window to confirm. After that, the modpack appears under Instances.";
}

// Files you put there yourself have no note that says where they're from. Modrinth and CurseForge know their files
// by a fingerprint. If one of them recognizes it, it gets a note like the others: then it can be updated, and after
// restoring a backup it can be downloaded again. The rest is copied into your backup by OpenClient.
const asked = new Set();
const post = async (url, body) => JSON.parse(await call("net.fetch", { url, json: body }));
async function recognize(c) {
  if (c.root !== "instances") return 0;
  const todo = [];
  for (const kind of ["mods", "packs", "shaders"]) for (const i of c[kind]) {
    const key = `${c.key}/${kind}/${i.plain}/${i.size}/${!!s.keys.curseforge}`;
    if (!i.from && !i.dir && !i.tweaks && !asked.has(key)) todo.push({ kind, i, key });
  }
  if (!todo.length) return 0;
  say(`Checking where ${todo.length === 1 ? todo[0].i.name : `${todo.length} files`} came from...`);
  const found = [];
  try {
    for (const t of todo) t.hash = await call("fs.hash", { root: c.root, path: place(c, t.kind, t.i.file) });
    const r = await post(`${MODRINTH}/version_files`, { hashes: todo.map((t) => t.hash.sha512), algorithm: "sha512" });
    for (const t of todo) {
      const v = r[t.hash.sha512], file = v?.files.find((f) => f.hashes.sha512 === t.hash.sha512);
      if (!file) continue;
      const about = await SHOPS.modrinth.about(v.project_id);
      found.push([t, { source: "modrinth", project: v.project_id, version: v.id, number: v.version_number, name: about.title, slug: about.slug, url: file.url, format: "sha512", hash: t.hash.sha512 }]);
    }
    const left = todo.filter((t) => !found.some(([x]) => x === t));
    if (left.length && s.keys.curseforge) {
      const m = (await post(`${CURSE}/fingerprints/432`, { fingerprints: left.map((t) => t.hash.murmur2) })).data.exactMatches;
      for (const t of left) {
        const hit = m.find((x) => x.file.fileFingerprint === t.hash.murmur2);
        // Some makers don't allow other apps to download their files. Those we can't get again, so they stay yours to keep.
        if (hit?.file.downloadUrl) found.push([t, await SHOPS.curseforge.file(hit.file, hit.id)]);
      }
    }
    for (const t of todo) asked.add(t.key);
  } catch { if (!found.length) return 0; } // offline, or a refused key: try again next time
  for (const [{ kind, i }, f] of found) {
    // Never overwrite the note of another file that's still there.
    const base = (f.slug || cleanName(f.name)).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-");
    const taken = c[kind].some((x) => x !== i && x.from?.slug === `${base}.pw.toml`);
    await call("fs.writeText", { root: c.root, path: place(c, kind, `.index/${base}${taken ? `-${f.version}` : ""}.pw.toml`), text: writeIndex({ ...f, file: i.plain }) });
  }
  for (const kind of new Set(found.map(([t]) => t.kind))) c[kind] = await loadContent(c, kind);
  return found.length;
}

/** For files you downloaded in your browser. */
async function addFile(kind) {
  if (kind === "modpacks") {
    const f = await call("fs.import", { root: "instances", path: INBOX, types: ["mrpack", "zip"], temporary: true });
    return f && importPack(`{instances}/${f[0]}`);
  }
  const c = s.cur;
  const f = await call("fs.import", { root: c.root, path: `${c.dir}/${KINDS[kind].dir}`, types: KINDS[kind].types ?? ["zip"], ...(kind === "worlds" ? { folder_with: "level.dat" } : {}) });
  if (!f) return;
  await loadInstance(c.key, kind);
  const known = kind === "worlds" ? 0 : await recognize(s.cur);
  s.note = `Added ${f.map((x) => x.split("/").pop()).join(", ")}.${known ? " It was recognized, so it can be updated and downloaded again." : ""}`;
}

// ------------------------------------------------------------------ Vanilla Tweaks

// vanillatweaks.net makes one pack out of the tweaks that you choose. We do what its own page does: get the list for a
// version, send the choices, and download the zip that it makes. Its rules: free to use, with their name next to it.
// The site asks robots to skip its lists and downloads. So a list is kept for half a day, only pictures that you can see
// are loaded, and a pack is only made when you press Download. Never do that by itself, and never work around a block.
const TWEAKS = "https://vanillatweaks.net", HALF_DAY = 12 * 3600e3;
const TWEAK_FILE = "Vanilla Tweaks (OpenClient).zip"; // the resource pack that this tab makes
const TWEAK_KINDS = {
  resource: { title: "Resource Packs", list: "rpcategories", make: "zipresourcepacks", icons: "resourcepacks", previews: true },
  data: { title: "Data Packs", list: "dpcategories", make: "zipdatapacks", icons: "datapacks" },
  crafting: { title: "Crafting Tweaks", list: "ctcategories", make: "zipcraftingtweaks", icons: "craftingtweaks", previews: true },
};
/** Their lists are per big version: 1.21.4 uses 1.21. Test versions of the game have none. */
const tweakVersion = (v) => /^(\d+\.\d+)(\.\d+)?$/.exec(v)?.[1] ?? "";
const plainText = (t) => String(t ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&").trim();

/** The site writes in red what a tweak doesn't work with. That's always at the end. */
function aboutTweak(html) {
  const red = /^([\s\S]*?)<(\w+)[^>]*(?:red\b|#f00\b|#ff0000|warn|incompat|error)[^>]*>([\s\S]*?)<\/\2>\W*$/i.exec(String(html ?? ""));
  return red ? { about: plainText(red[1]), warn: plainText(red[3]) } : { about: plainText(html), warn: "" };
}

/** Their categories can hold other categories. Here it's one flat list. `path` is how the site itself calls a category. */
function readTweaks(data) {
  const out = [], look = (categories, path, title, warning) => {
    for (const c of categories ?? []) {
      const p = path + String(c.category).toLowerCase().replace(/[^a-z0-9]/g, "-"), t = title + c.category, w = plainText(c.warning?.text) || warning;
      if (c.packs?.length) out.push({ path: p, title: t, warning: w, packs: c.packs.map((x) => ({ id: String(x.name), title: plainText(x.display) || String(x.name), ...aboutTweak(x.description), clash: (x.incompatible ?? []).map(String), picture: `${x.name}.${x.previewExtension || "png"}`, path: p, category: t })) });
      look(c.categories, `${p}.`, `${t} › `, w);
    }
  };
  look(data?.categories, "", "", "");
  return out.length ? out : null;
}

/** The list for one version. null: they don't have it. Throws when the site can't be reached. */
async function tweakList(kind, version) {
  const path = `${INBOX}/vanilla-tweaks/${version}-${kind}.json`;
  const kept = await call("fs.readText", { root: "instances", path }).then(JSON.parse).catch(() => null);
  if (kept && Date.now() - kept.at < HALF_DAY && kept.at <= Date.now() && globalThis.navigator?.onLine !== false) return readTweaks(kept.data);
  let data = null;
  try { data = await json(`${TWEAKS}/assets/resources/json/${version}/${TWEAK_KINDS[kind].list}.json`); } catch (e) {
    // "Not found" is an answer too, and so is a page instead of a list. Anything else means that we don't know.
    if (!/error 404\b/.test(e.message ?? e) && !(e instanceof SyntaxError)) throw e;
  }
  await call("fs.writeText", { root: "instances", path, text: JSON.stringify({ at: Date.now(), data }) }).catch(() => {});
  return readTweaks(data);
}

/** What you're choosing, per instance. It stays while OpenClient is open, also when you look at another instance. */
const tweaking = {};
const noted = (c) => ({ root: c.root, path: `${c.id}/vanilla-tweaks.json` });
/** What you made before. Per kind: { version, packs, files, worlds, fresh, known, has }. It's in the backup, the packs aren't. */
const readNoted = async (c) => (await list(c.root, c.id)).some((f) => f.name === "vanilla-tweaks.json") ? JSON.parse(await call("fs.readText", noted(c))) : {};
const note = (c) => call("fs.writeText", { ...noted(c), text: JSON.stringify(c.tweaks.made, null, 1) });
const made = (c, kind) => (c.tweaks?.made[kind]?.packs ? c.tweaks.made[kind] : null);

/** Reads what you made, and gets the lists in the background: opening an instance never waits for the site. */
async function loadTweaks(c) {
  if (c.root !== "instances" || !s.info.form) return;
  const t = (c.tweaks = tweaking[c.key] ??= { made: {}, picks: {}, lists: {}, version: null, away: false, kind: "resource", shut: {}, query: "" });
  try { t.made = await readNoted(c); } catch { return void (c.tweaks = null); } // never write over a note that we can't read
  for (const kind in TWEAK_KINDS) t.picks[kind] ??= Object.fromEntries((made(c, kind)?.packs ?? []).map((p) => [p.id, true]));
  await newWorlds(c).catch(() => {}); // it tries again the next time
  await turnOnTweaks(c).catch(() => {});
  void getTweakLists(c.key, c.version);
}
async function getTweakLists(key, minecraft) {
  const t = tweaking[key], version = tweakVersion(minecraft);
  if (t.asking || (t.version === version && !t.away && !t.stale && Date.now() - t.time < HALF_DAY)) return;
  t.asking = true;
  try {
    const found = version ? await Promise.all(Object.keys(TWEAK_KINDS).map(async (k) => [k, await tweakList(k, version)])) : [];
    Object.assign(t, { lists: Object.fromEntries(found), away: false });
  } catch { Object.assign(t, { lists: {}, away: true }); } finally { Object.assign(t, { asking: false, stale: false, version, time: Date.now() }); }
  if (s.cur?.key !== key) return;
  if (s.cur.version !== minecraft) return getTweakLists(key, s.cur.version);
  if (!s.busy) draw();
}

/** Which subtabs there are now. Without internet only the ones where you made something. */
const tweakTabs = (c) => (c.tweaks && c.tweaks.version === tweakVersion(c.version) ? Object.keys(TWEAK_KINDS).filter((k) => (c.tweaks.away ? made(c, k) : c.tweaks.lists[k])) : []);
/** The tweaks you chose that exist for this version, and the names of the ones that don't. */
function chosenTweaks(c, kind) {
  const picks = c.tweaks.picks[kind], all = (c.tweaks.lists[kind] ?? []).flatMap((x) => x.packs), found = new Map();
  for (const p of all) if (picks[p.id] && !found.has(p.id)) found.set(p.id, p);
  const names = new Map((made(c, kind)?.packs ?? []).map((p) => [p.id, p.title]));
  return { packs: [...found.values()], gone: Object.keys(picks).filter((id) => picks[id] && !found.has(id)).map((id) => names.get(id) ?? id) };
}
function clashes(packs) {
  const out = [];
  packs.forEach((a, i) => { for (const b of packs.slice(i + 1)) if (a.clash.includes(b.id) || b.clash.includes(a.id)) out.push(`${a.title} and ${b.title}`); });
  return out;
}

const tweakStore = (c, kind) => `${c.id}/.vanilla-tweaks/${kind}`; // data packs wait here on their way to your worlds
const inWorld = (c, world, file) => `${c.dir}/saves/${world}/datapacks/${file}`;
const worldsOf = (c, kind) => (c.tweaks.made[kind] ??= {}, Object.assign(c.tweaks.made[kind], { worlds: c.tweaks.made[kind].worlds ?? [], known: c.tweaks.made[kind].known ?? [], has: c.tweaks.made[kind].has ?? {} }));

/** Makes the worlds match your choice. False if you said no to deleting: then those files stay, and it asks again later. */
async function toWorlds(c, kind, ask = true) {
  const m = worldsOf(c, kind), there = c.worlds.map((w) => w.id), old = [], files = m.packs ? m.files ?? [] : [];
  const want = Object.fromEntries(there.map((w) => [w, m.worlds.includes(w) ? files : []]));
  for (const w of there) {
    const now = (await list(c.root, `${c.dir}/saves/${w}/datapacks`)).map((f) => f.name);
    for (const f of want[w]) {
      if (now.includes(f) && m.has[w]?.includes(f) && !m.renew) continue;
      const data = await call("fs.readBytes", { root: c.root, path: `${tweakStore(c, kind)}/${f}` }).catch(() => { throw new Error("The packs aren't on this computer anymore. Press Download first."); });
      await call("fs.writeBytes", { root: c.root, path: inWorld(c, w, f), data });
      m.has[w] = [...new Set([...(m.has[w] ?? []), f])];
    }
    m.has[w] = (m.has[w] ?? []).filter((f) => want[w].includes(f) || now.includes(f));
    old.push(...m.has[w].filter((f) => !want[w].includes(f)).map((f) => [w, f]));
  }
  delete m.renew;
  m.has = Object.fromEntries(Object.entries(m.has).filter(([w, f]) => there.includes(w) && f.length));
  m.known = there;
  await note(c);
  if (!old.length || !ask) return true;
  if (!(await remove(c, ...old.map(([w, f]) => inWorld(c, w, f))))) return false;
  for (const [w, f] of old) m.has[w] = m.has[w].filter((x) => x !== f);
  m.has = Object.fromEntries(Object.entries(m.has).filter(([, f]) => f.length));
  await note(c);
  return true;
}
/** Worlds that you made since the last time get the packs too, if you switched that on. */
async function newWorlds(c) {
  if (s.info.running) return;
  for (const kind of ["data", "crafting"]) {
    const m = made(c, kind), add = m?.fresh ? c.worlds.map((w) => w.id).filter((w) => !m.known.includes(w)) : [];
    if (!add.length) continue;
    const before = m.worlds;
    m.worlds = [...new Set([...before, ...add])];
    try { await toWorlds(c, kind, false); } catch (e) { m.worlds = before; throw e; }
  }
}

/** Turns the resource pack on in Minecraft's own settings, once. A new instance only has those after the first start. */
async function turnOnTweaks(c) {
  if (c.root !== "instances") return;
  const t = c.tweaks?.made ?? tweaking[c.key]?.made ?? (await readNoted(c));
  if (!t.resource?.turnOn || (await call("system.info")).running) return;
  if (!(await list(c.root, c.dir)).some((f) => f.name === "options.txt")) return;
  const file = { root: c.root, path: `${c.dir}/options.txt` }, text = await call("fs.readText", file);
  const old = /^1\.([0-9]|1[0-2])(\.|$)/.test(c.version), name = old ? TWEAK_FILE : `file/${TWEAK_FILE}`; // since 1.13 there's "file/" in front
  const line = /^resourcePacks:(.*)$/m, on = JSON.parse(line.exec(text)?.[1].trim() || (old ? "[]" : '["vanilla"]'));
  if (!on.includes(name)) {
    const now = `resourcePacks:${JSON.stringify([...on, name])}`; // the last one goes on top
    await call("fs.writeText", { ...file, text: line.test(text) ? text.replace(line, () => now) : `${text.replace(/\n?$/, "\n")}${now}\n` });
  }
  delete t.resource.turnOn;
  await call("fs.writeText", { ...noted(c), text: JSON.stringify(t, null, 1) });
}

async function gameClosed(c) {
  s.info = await call("system.info");
  if (s.info.running) throw new Error("Close PrismLauncher and the game first.");
}
async function makeTweaks(c, kind) {
  await gameClosed(c);
  const k = TWEAK_KINDS[kind], { packs } = chosenTweaks(c, kind), version = tweakVersion(c.version), m = c.tweaks.made[kind] ?? {};
  if (!packs.length) throw new Error("Choose at least one tweak first.");
  if (kind !== "resource" && !m.fresh && !m.worlds?.some((w) => c.worlds.some((x) => x.id === w))) throw new Error("Choose a world first, or switch on \"Also in worlds that I make later\".");
  const choice = {};
  for (const p of packs) (choice[p.path] ??= []).push(p.id);
  let r;
  try { r = JSON.parse(await call("net.fetch", { url: `${TWEAKS}/assets/server/${k.make}.php`, form: { packs: JSON.stringify(choice), version } })); }
  catch (e) { throw new Error(e instanceof SyntaxError ? "Vanilla Tweaks sent something that I can't read. Try again later." : `Vanilla Tweaks couldn't make your pack. ${e.message}`); }
  if (r.status !== "success" || !String(r.link).startsWith("/")) throw new Error(`Vanilla Tweaks couldn't make your pack${r.message ? `: ${plainText(r.message)}` : "."}`);
  say("Downloading your pack...");
  const url = TWEAKS + encodeURI(decodeURI(r.link)), ref = { name: `Vanilla Tweaks: ${k.title}` };
  const about = { version, packs: packs.map(({ id, title }) => ({ id, title })) };
  if (kind === "resource") {
    await call("fs.download", { url, root: c.root, path: place(c, "packs", TWEAK_FILE), ref });
    c.tweaks.made.resource = { ...about, turnOn: true };
    await note(c);
    await turnOnTweaks(c);
    s.note = c.tweaks.made.resource.turnOn ? "Your resource pack is ready. Start the game once, and OpenClient turns the pack on after that." : "Your resource pack is ready, and turned on in Minecraft.";
  } else {
    // The data packs come as zips in one zip. The crafting tweaks are one data pack.
    const store = tweakStore(c, kind), got = await call("fs.download", kind === "data" ? { url, root: c.root, path: store, unpack: ["zip"], ref } : { url, root: c.root, path: `${store}/Vanilla Tweaks Crafting.zip`, ref });
    const files = got.map((p) => p.split("/").pop()), before = (m.files ?? []).filter((f) => !files.includes(f));
    c.tweaks.made[kind] = { ...worldsOf(c, kind), ...about, files, renew: true };
    const clean = await toWorlds(c, kind);
    for (const f of before) await call("fs.remove", { root: c.root, path: `${store}/${f}` }).catch(() => {});
    const n = Object.keys(c.tweaks.made[kind].has).filter((w) => c.tweaks.made[kind].worlds.includes(w)).length;
    s.note = `Your ${kind === "data" ? "data packs are" : "crafting tweaks are"} ready${n ? `, in ${n} world${n === 1 ? "" : "s"}` : ". New worlds get them after you made the world and closed the game"}.${clean ? "" : " The old ones that you didn't delete are still in there."}`;
  }
  c.tweaks.picks[kind] = Object.fromEntries(packs.map((p) => [p.id, true]));
  await loadInstance(c.key, "packs");
}
async function removeTweaks(c, kind) {
  await gameClosed(c);
  const m = c.tweaks.made[kind];
  if (kind === "resource") {
    if (c.packs.some((i) => i.tweaks) && !(await remove(c, place(c, "packs", TWEAK_FILE)))) return;
  } else {
    const worlds = m.worlds;
    m.worlds = [];
    if (!(await toWorlds(c, kind))) { m.worlds = worlds; return note(c); }
    for (const f of m.files ?? []) await call("fs.remove", { root: c.root, path: `${tweakStore(c, kind)}/${f}` }).catch(() => {});
  }
  delete c.tweaks.made[kind];
  c.tweaks.picks[kind] = {};
  await note(c);
  await loadInstance(c.key, "packs");
  s.note = "It's removed.";
}

function tweakBlocks(c) {
  const t = c.tweaks, tabs = tweakTabs(c), kind = tabs.includes(t.kind) ? t.kind : tabs[0], k = TWEAK_KINDS[kind], m = made(c, kind), version = tweakVersion(c.version);
  const worlds = kind === "resource" ? [] : [
    { type: "heading", text: "Worlds" }, T("Minecraft keeps these per world. Choose where they go."),
    { type: "list", id: "vt:world", items: c.worlds.map((w) => ({ id: w.id, title: w.name, subtitle: w.last ? `last played ${date(w.last)}` : "", on: !!t.made[kind]?.worlds?.includes(w.id) })) },
    { type: "toggle", id: "vt:fresh", label: "Also in worlds that I make later", value: !!t.made[kind]?.fresh },
  ];
  const head = [{ type: "tabs", id: "vt:kind", value: kind, options: tabs.map((id) => ({ id, title: TWEAK_KINDS[id].title })) }, ...status()];
  const lost = kind === "resource" && m && !c.packs.some((i) => i.tweaks) ? [T("The pack isn't on this computer. Press Download to get it again.")] : [];
  if (t.away) return [
    ...head, T(`Vanilla Tweaks can't be reached now, so you can't change your choice. This is what you made for Minecraft ${m.version}:\n${m.packs.map((p) => `• ${p.title}`).join("\n")}`),
    B("vt:retry", "Try again"), B("vt:remove", "Remove it"), ...worlds,
  ];
  const { packs, gone } = chosenTweaks(c, kind), bad = clashes(packs), cats = t.lists[kind], same = m && m.version === version && m.packs.length === packs.length && packs.every((p) => m.packs.some((x) => x.id === p.id));
  const q = t.query.trim().toLowerCase(), shut = (t.shut[kind] ??= { chosen: true }), on = (list) => list.filter((p) => t.picks[kind][p.id]).length;
  const drawer = (item, label, note, inside = false) => (s.info.drawers ? { type: "drawer", id: "vt:drawer", item, label, note, inside, open: !shut[item] } : { type: "heading", text: label });
  const isOpen = (item) => !s.info.drawers || !shut[item], counted = (list) => (on(list) ? `${on(list)} of ${list.length} chosen` : `${list.length}`);
  const boxes = (list) => Array.from({ length: Math.ceil(list.length / 100) }, (_, i) => ({ type: "tiles", id: "vt:pick", columns: 0, wrap: true, items: list.slice(i * 100, i * 100 + 100).map((p) => ({ // OpenClient draws 100 boxes per block
    id: p.id, title: p.title, on: !!t.picks[kind][p.id], badge: t.picks[kind][p.id] ? "✓" : "",
    image: { url: `${TWEAKS}/assets/resources/icons/${k.icons}/${version}/${encodeURIComponent(p.id)}.png` },
    hint: { text: p.about, warn: p.warn, image: k.previews ? { url: `${TWEAKS}/assets/resources/previews/${k.icons}/${version}/${encodeURIComponent(p.picture)}` } : null },
  })) }));
  const filled = (x) => [...(x.warning ? [T(`⚠ ${x.warning}`)] : []), ...boxes(x.packs)];

  // All categories below each other, like on the site. Each one is a drawer, and smaller categories are drawers in there.
  const tops = [...new Map(cats.map((x) => [x.path.split(".")[0], x.title.split(" › ")[0]]))];
  function drawers() {
    return [
      drawer("chosen", "What you chose", `${packs.length}`), ...(isOpen("chosen") ? (packs.length ? boxes(packs) : [T("You didn't choose anything yet.")]) : []),
      ...tops.flatMap(([id, title]) => {
        const all = cats.filter((x) => x.path.split(".")[0] === id);
        return [drawer(id, title, counted(all.flatMap((x) => x.packs))), ...(isOpen(id) ? all.flatMap((x) => (x.path === id ? filled(x) : [drawer(x.path, x.title.slice(title.length + 3), counted(x.packs), true), ...(isOpen(x.path) ? filled(x) : [])])) : [])];
      }),
    ];
  }
  /** Searching looks in every category, also in closed ones. */
  function results() {
    let room = 100;
    const all = cats.map((x) => ({ ...x, packs: x.packs.filter((p) => `${p.title} ${p.about} ${p.warn}`.toLowerCase().includes(q)) })).filter((x) => x.packs.length), found = all.reduce((n, x) => n + x.packs.length, 0);
    const out = all.flatMap((x) => { const show = x.packs.slice(0, room); room -= show.length; return show.length ? [{ type: "heading", text: x.title }, ...filled({ ...x, packs: show })] : []; });
    return [...out, ...(found ? [] : [T("Nothing found.")]), ...(found > 100 ? [T(`And ${found - 100} more. Type a longer word to find them.`)] : [])];
  }
  const get = B("vt:get", same ? "Download again" : "Download", { main: true, confirm: bad.length ? `These don't work together: ${bad.slice(0, 3).join("; ")}. Do you want to download it anyway?`.slice(0, 390) : "" });
  const news = m && m.version !== version ? ` You made this for Minecraft ${m.version}. Press Download to get it for ${version}.` : m && !same ? " You changed your choice. Press Download to use it." : "";
  return [
    ...head,
    T(`Made by vanillatweaks.net, for Minecraft ${version}. ${packs.length ? `${packs.length} chosen.` : "Choose what you like, and press Download."}${news}`), // one line, so the page doesn't jump at your first choice
    ...lost,
    ...(gone.length ? [T(`Not there for Minecraft ${version}: ${gone.join(", ")}.`)] : []), ...(bad.length ? [T(`⚠ These don't work together: ${bad.slice(0, 5).join("; ")}.`)] : []),
    get,
    ...(packs.length ? [B("vt:clear", "Choose nothing")] : []), ...(m ? [B("vt:remove", "Remove it")] : []), B("vt:site", "Open vanillatweaks.net"), ...worlds,
    { type: "heading", text: "Tweaks" }, { type: "input", id: "vt:search", label: "Search", value: t.query },
    ...(q ? results() : [...(s.info.drawers ? [B("vt:all", tops.every(([id]) => shut[id]) ? "Open all categories" : "Close all categories")] : []), ...drawers()]),
    get, // the page is long, so you don't have to go back up
  ];
}

function tweakAction(c, what, { item, value, open }) {
  const t = c.tweaks, tabs = tweakTabs(c), kind = tabs.includes(t.kind) ? t.kind : tabs[0];
  if (!kind) return;
  switch (what) {
    case "kind": Object.assign(t, { kind: value, query: "" }); s.note = s.error = ""; return draw();
    case "drawer": t.shut[kind][item] = !open; return draw();
    case "all": {
      const tops = [...new Set(t.lists[kind].map((x) => x.path.split(".")[0]))], close = !tops.every((id) => t.shut[kind][id]);
      for (const id of tops) t.shut[kind][id] = close;
      return draw();
    }
    case "search": t.query = value; return draw();
    case "pick":
      if (t.picks[kind][item]) delete t.picks[kind][item]; else t.picks[kind][item] = true;
      return draw();
    case "clear": t.picks[kind] = {}; return draw();
    case "get": return work("Vanilla Tweaks is making your pack...", () => makeTweaks(c, kind));
    case "remove": return work("Removing...", () => removeTweaks(c, kind));
    case "retry": return work("Looking for Vanilla Tweaks...", () => getTweakLists(c.key, c.version));
    case "site": return work("", () => call("ui.openUrl", { url: `${TWEAKS}/` }));
    case "fresh": return work("Saving...", async () => { const m = worldsOf(c, kind); m.fresh = value; m.known = c.worlds.map((w) => w.id); await note(c); });
    case "world": return work(made(c, kind) ? "Changing your world..." : "Saving...", async () => {
      if (made(c, kind)) await gameClosed(c);
      const m = worldsOf(c, kind), before = m.worlds;
      m.worlds = value ? [...before, item] : before.filter((w) => w !== item);
      if (!made(c, kind)) return note(c);
      try { if (await toWorlds(c, kind)) return; } catch (e) { m.worlds = before; await note(c); throw e; }
      if (!value) { m.worlds = before; await note(c); } // you kept them, so this world still has them
    });
  }
}

// ------------------------------------------------------------------ worlds and servers

const MODES = ["Survival", "Creative", "Adventure", "Spectator"];
async function loadWorlds(c) {
  const items = s.info.backup && c.root === "instances" ? await call("backup.items").catch(() => []) : [], out = [];
  for (const f of await list(c.root, `${c.dir}/saves`)) {
    if (!f.dir) continue;
    const path = `${c.dir}/saves/${f.name}`, item = items.find((i) => i.id.endsWith(`/${path}`));
    const w = { id: f.name, name: f.name, path, item, icon: (await list(c.root, path)).some((x) => x.name === "icon.png") };
    try {
      const d = readNbt(await gunzip(toBytes(await call("fs.readBytes", { root: c.root, path: `${path}/level.dat` })))).v.get("Data").v;
      const get = (k) => d.get(k)?.v;
      w.name = get("LevelName") || f.name;
      w.last = Number(get("LastPlayed") ?? 0);
      w.mode = get("hardcore") ? "Hardcore" : MODES[get("GameType")];
      w.version = get("Version")?.get("Name")?.v;
    } catch {} // a damaged or very old world still gets listed, just with less detail
    out.push(w);
  }
  return out.sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
}

const serversFile = (c) => ({ root: c.root, path: `${c.dir}/servers.dat` });
async function readServers(c) {
  const there = (await list(c.root, c.dir)).some((f) => f.name === "servers.dat");
  // A file that can't be read must stop us: writing a new list would throw the old one away.
  const nbt = there ? readNbt(await gunzip(toBytes(await call("fs.readBytes", serversFile(c))))) : { t: 10, name: "", v: new Map() };
  if (!nbt.v.has("servers")) nbt.v.set("servers", { t: 9, v: { of: 10, items: [] } });
  return nbt;
}
const loadServers = async (c) => (await readServers(c).catch(() => ({ v: new Map() }))).v.get("servers")?.v.items.map((m) => ({ name: m.get("name")?.v ?? "", ip: m.get("ip")?.v ?? "", hidden: !!m.get("hidden")?.v })) ?? [];
async function changeServers(c, change) {
  s.info = await call("system.info");
  if (s.info.running) throw new Error("Close the game first. Otherwise it overwrites this change.");
  const nbt = await readServers(c), l = nbt.v.get("servers").v;
  l.of = 10;
  change(l.items);
  await call("fs.writeBytes", { ...serversFile(c), data: toBase64(writeNbt(nbt)) });
  await loadInstance(c.key, "servers");
}

// ------------------------------------------------------------------ screens

const T = (text) => ({ type: "text", text }), B = (id, label, extra = {}) => ({ type: "button", id, label, ...extra });
const opts = (o) => Object.entries(o).map(([id, title]) => ({ id, title }));
const status = () => [...(s.busy ? [T(s.busy)] : []), ...(s.error ? [T(`⚠ ${s.error}`)] : []), ...(s.note ? [T(s.note)] : [])];

/** Minecraft version, loader, and the loader's own version. */
function versionFields(w) {
  const mc = (s.minecraft ?? []).filter((v) => s.snapshots || v.type === "release" || v.id === w.version).slice(0, 900);
  return [
    { type: "select", id: "w:version", label: "Minecraft version", value: w.version, options: mc.map((v) => ({ id: v.id, title: v.type === "release" ? v.id : `${v.id} (${v.type.replace("_", " ")})` })) },
    { type: "toggle", id: "snapshots", label: "Also show snapshots and very old versions", value: s.snapshots },
    { type: "select", id: "w:loader", label: "Mod loader", value: w.loader || "none", options: [{ id: "none", title: "None (no mods)" }, ...Object.entries(LOADERS).map(([id, l]) => ({ id, title: l.name }))] },
    ...(w.loader ? [w.versions?.length ? { type: "select", id: "w:loaderVersion", label: `${LOADERS[w.loader].name} version`, value: w.loaderVersion, options: w.versions.slice(0, 300).map((v) => ({ id: v.version, title: v.recommended ? `${v.version} (recommended)` : v.version })) } : T(`${LOADERS[w.loader].name} doesn't exist for Minecraft ${w.version} yet.`)] : []),
  ];
}

/** The file you already have of something in the shop. */
const installed = (b, id) => s.cur && ["mods", "packs", "shaders"].includes(b.kind) && s.cur[b.kind].find((i) => i.from?.source === b.source && i.from.project === String(id));

function shopBlocks() {
  const b = s.shop, k = KINDS[b.kind], curse = b.source === "curseforge", ready = SHOPS[b.source].ready(), refused = curse && ready && s.refused;
  const have = (id) => !!installed(b, id);
  return [
    B("shop:close", b.kind === "modpacks" ? "‹ Back" : "‹ Back to what you have", { back: true }),
    ...(k.modrinth ? [{ type: "select", id: "shop:source", label: "Look on", value: b.source, options: opts({ modrinth: "Modrinth", curseforge: "CurseForge" }) }] : []),
    ...(ready && !refused ? [{ type: "input", id: "shop:search", label: `Search ${k.title.toLowerCase()}`, value: b.query }] : []),
    ...(b.kind === "mods" ? [T(`Shows what works with ${loaderName(s.cur)}.`)] : []),
    ...(curse && !ready ? [
      T("CurseForge only lets other apps in with a personal key. You can request one for free at console.curseforge.com. Without a key: find it in your browser, download it there, and add the file here."),
      { type: "secret", id: "curseforge" }, B("shop:key", "Request a key"),
    ] : []),
    ...(refused ? [...status(), { type: "secret", id: "curseforge" }, B("shop:key", "Open the CurseForge console")] : []),
    ...(curse ? [B("shop:site", "Open CurseForge in your browser")] : []),
    B("shop:file", "Add a downloaded file"), ...(refused ? [] : status()),
    { type: "list", id: "hit", items: b.hits.map((h) => ({ id: h.id, title: h.title, subtitle: `${h.about} · by ${h.by ?? "unknown"} · ${Number(h.downloads).toLocaleString()} downloads${h.blocked ? " · only through CurseForge itself" : ""}`, image: h.icon ? { url: h.icon } : null, action: h.blocked ? "" : have(h.id) ? "Install again" : "Install", more: [...(have(h.id) ? [{ id: "remove", label: "Remove" }] : []), { id: "page", label: "Page" }] })) },
    ...(ready && !b.hits.length && !s.busy && !s.error ? [T("Nothing found.")] : []),
    ...(b.more ? [B("shop:more", "Show more")] : []),
  ];
}

function contentBlocks(c, kind) {
  if (s.shop?.kind === kind) return shopBlocks();
  const k = KINDS[kind], items = c[kind], ups = items.filter((i) => c.updates[`${kind}/${i.plain}`]);
  if (kind === "mods" && !c.loader) return [...status(), T("This instance has no mod loader, so it can't use mods. Choose one in the Version tab."), ...(items.length ? [T(`It does have ${items.length} mods in its folder.`)] : [])];
  return [
    B(`browse:${kind}`, `Browse ${k.title.toLowerCase()}`, { main: true }), B(`file:${kind}`, "Add a downloaded file"),
    ...(items.some((i) => i.from) ? [B(`check:${kind}`, "Check for updates")] : []),
    ...(ups.length ? [B(`updateall:${kind}`, `Update all (${ups.length})`)] : []), B(`folder:${k.dir}`, "Open folder"), ...status(),
    ...(items.missing.length ? [T(`${items.missing.length} aren't on this computer yet, for example because you restored a backup.`), B(`missing:${kind}`, `Download ${items.missing.length} missing`)] : []),
    ...(items.length ? [] : [T(`No ${k.title.toLowerCase()} yet.`)]),
    ...(s.info.backup && items.some((i) => !i.from && !i.tweaks) ? [T(`"Added by you" means: not found on Modrinth${s.keys.curseforge ? " or CurseForge" : ""}, so it can't be downloaded again. OpenClient copies those files into your backup. You can switch that off in Settings > Backup.`)] : []),
    { type: "list", id: `item:${kind}`, items: items.map((i) => ({
      id: i.file, title: i.name, subtitle: [i.from?.number || i.plain, i.dir ? "folder" : size(i.size), i.from?.source ? SHOPS[i.from.source].name : i.from ? "" : i.tweaks ? "from the Vanilla Tweaks tab" : "added by you"].filter(Boolean).join(" · "),
      ...(kind === "mods" ? { on: i.on } : {}), more: [...(c.updates[`${kind}/${i.plain}`] ? [{ id: "update", label: "Update" }] : []), { id: "delete", label: "Delete" }],
    })) },
  ];
}

function instanceTabs(c) {
  const g = (k) => c.cfg[k] === "true", tab = (id, title, blocks) => ({ id, title, blocks });
  const field = (k, label, d = "") => ({ type: "input", id: `cfg:${k}`, label, value: c.cfg[k] ?? d });
  const flag = (k, label) => ({ type: "toggle", id: `flag:${k}`, label, value: g(k) });
  const locked = s.info.running ? [T("PrismLauncher is open. Close it and the game to change something here.")] : [];
  if (c.root === "other") return [
    tab("info", "Instance", [B("play", "Play", { main: true }), B("pin", s.pinned.includes(c.key) ? "Remove from main page" : "Add to main page"), B("folder:", "Open folder"), B("prismedit", "Edit in PrismLauncher"), ...status(),
      T(`Minecraft ${loaderName(c)} · ${played(c)}\nThis one belongs to another PrismLauncher on this computer. You can play it here, but editing happens there, and it isn't in OpenClient's backup.`)]),
    tab("logs", "Logs", [...(c.logs.length ? [{ type: "log", text: c.logText }] : [T("No logs yet.")])]),
  ];
  const w = c.want, changed = w.version !== c.version || w.loader !== c.loader || w.loaderVersion !== c.loaderVersion;
  return [
    tab("info", "Instance", [
      B("play", "Play", { main: true }), B("pin", s.pinned.includes(c.key) ? "Remove from main page" : "Add to main page"), B("folder:", "Open folder"),
      B("deleteinstance", "Delete instance"), ...status(),
      { type: "input", id: "cfg:name", label: "Name", value: c.name },
      T([`Minecraft ${loaderName(c)}${c.loaderVersion ? ` (${c.loaderVersion})` : ""}`, played(c), ["mods", "packs", "shaders", "worlds"].map((k) => `${c[k].length} ${c[k].length === 1 ? KINDS[k].one : KINDS[k].title.toLowerCase()}`).join(", ")].join("\n")),
    ]),
    tab("version", "Version", [...locked, ...versionFields(w), ...status(), ...(changed ? [B("applyversion", "Use this version", { main: true, confirm: c.worlds.length ? "Worlds that you open in a newer version can't go back to an older one. Make sure your worlds are backed up first." : "" })] : [T(`This instance uses ${loaderName(c)}.`)])]),
    ...["mods", "packs"].map((k) => tab(k, KINDS[k].title, contentBlocks(c, k))),
    ...(tweakTabs(c).length ? [tab("tweaks", "Vanilla Tweaks", tweakBlocks(c))] : []),
    tab("shaders", KINDS.shaders.title, contentBlocks(c, "shaders")),
    tab("worlds", "Worlds", s.shop?.kind === "worlds" ? shopBlocks() : [
      B("browse:worlds", "Browse worlds", { main: true }), B("file:worlds", "Add a downloaded world"), B("folder:saves", "Open folder"), ...status(),
      ...(c.worlds.length ? [] : [T("No worlds yet. Make one in the game, or add one here.")]),
      ...(c.worlds.length && !s.info.backup && c.root === "instances" ? [T("Want your worlds backed up? Choose a folder under Backup in OpenClient's settings.")] : []),
      { type: "list", id: "world", items: c.worlds.map((x) => ({
        id: x.id, title: x.name, subtitle: [x.mode, x.version, x.last && `last played ${date(x.last)}`, x.item && size(x.item.size)].filter(Boolean).join(" · "), image: x.icon ? { root: c.root, path: `${x.path}/icon.png` } : null,
        action: "Play", more: [{ id: "folder", label: "Folder" }, { id: "delete", label: "Delete" }], ...(x.item ? { on: x.item.on !== false, onLabel: x.item.on === null ? "Back up (new)" : "Back up" } : {}),
      })) },
    ]),
    tab("servers", "Servers", [
      ...status(), { type: "list", id: "server", items: c.servers.map((x, i) => ({ id: String(i), title: x.name || x.ip, subtitle: x.ip + (x.hidden ? " · hidden in the game" : ""), action: "Play", more: [{ id: "remove", label: "Remove", confirm: `Remove ${x.name || x.ip} from the list?` }] })) },
      ...(c.servers.length ? [] : [T("No servers yet.")]), { type: "heading", text: "Add a server" },
      { type: "input", id: "server:name", label: "Name", value: c.newServer?.name ?? "" }, { type: "input", id: "server:ip", label: "Address, like play.example.com", value: c.newServer?.ip ?? "" }, B("server:add", "Add server"),
    ]),
    tab("shots", "Screenshots", [B("folder:screenshots", "Open folder"), ...status(), ...(c.shots.length ? [] : [T("No screenshots yet. Press F2 in the game to make one.")]), { type: "images", id: "shot", items: c.shots.slice(0, 200).map((f) => ({ id: f.name, title: f.name, image: { root: c.root, path: `${c.dir}/screenshots/${f.name}` }, more: [{ id: "delete", label: "Delete" }] })) }]),
    tab("notes", "Notes", [...locked, ...status(), { type: "editor", id: "cfg:notes", label: "Your notes about this instance", value: c.cfg.notes ?? "" }]),
    tab("options", "Options", [
      ...locked, ...status(), flag("OverrideMemory", "Choose how much memory the game gets"),
      ...(g("OverrideMemory") ? [T("In MB. 4096 is fine for most modpacks, big ones want 6144 to 8192."), field("MinMemAlloc", "Minimum memory", "512"), field("MaxMemAlloc", "Maximum memory", "4096")] : []),
      flag("OverrideWindow", "Choose the window size"),
      ...(g("OverrideWindow") ? [flag("LaunchMaximized", "Start maximized"), field("MinecraftWinWidth", "Width", "854"), field("MinecraftWinHeight", "Height", "480")] : []),
      { type: "select", id: "join", label: "Go straight to a server", value: g("JoinServerOnLaunch") ? c.cfg.JoinServerOnLaunchAddress ?? "" : "", options: [{ id: "", title: "No" }, ...c.servers.map((x) => ({ id: x.ip, title: x.name || x.ip }))] },
      flag("OverrideJavaLocation", "Use another Java"), ...(g("OverrideJavaLocation") ? [field("JavaPath", "Full path of the Java program")] : []),
      flag("OverrideJavaArgs", "Extra options for Java"), ...(g("OverrideJavaArgs") ? [field("JvmArgs", "Like -XX:+UseZGC")] : []),
      T("Anything you don't change here follows PrismLauncher's own settings."), B("prismedit", "Open in PrismLauncher"),
    ]),
    tab("logs", "Logs", [
      ...(c.logs.length ? [{ type: "select", id: "log", label: "Log", value: c.log, options: c.logs.map((l) => ({ id: l.path, title: `${l.name} (${new Date(l.time * 1000).toLocaleString()})` })) }] : [T("No logs yet. They appear after you played.")]),
      ...(c.logs.length ? [B("reloadlog", "Refresh")] : []), ...status(), ...(c.logs.length ? [{ type: "log", text: c.logText }] : []),
    ]),
  ];
}

function homeTabs() {
  const tab = (id, title, blocks) => ({ id, title, blocks });
  if (s.view === "new") return [tab("instances", "Settings", [
    B("home", "‹ Back to instances", { back: true }), { type: "input", id: "w:name", label: "Name", value: s.fresh.name }, ...versionFields(s.fresh), ...status(), B("create", "Create instance", { main: true }),
  ])];
  if (s.view === "instance" && s.cur) {
    const [first, ...rest] = instanceTabs(s.cur);
    return [{ ...first, id: "instances", blocks: [B("home", "‹ Back to instances", { back: true }), ...first.blocks] }, ...rest];
  }
  return [
    tab("instances", "Instances", [
      B("new", "New instance", { main: true }), B("reload", "Refresh"), ...status(),
      ...(s.info.installed ? [] : [s.info.installing ? T("Installing PrismLauncher...") : B("install", "Install PrismLauncher", { main: true })]),
      ...(s.instances.length ? [] : [T("No instances yet. Make one here, or find something under Modpacks. The first time, press Launch above and sign in to PrismLauncher with your Microsoft account.")]),
      { type: "list", id: "instance", items: s.instances.map((x) => ({ id: x.key, title: x.name, subtitle: `${loaderName(x)} · ${hours(x.played)}${x.root === "other" ? " · from your other PrismLauncher" : ""}`, action: "Play", more: [{ id: "edit", label: "Edit" }, { id: "pin", label: s.pinned.includes(x.key) ? "Remove from main page" : "Add to main page" }] })) },
    ]),
    tab("modpacks", "Modpacks", s.shop?.kind === "modpacks" ? shopBlocks() : [B("browse:modpacks", "Browse modpacks", { main: true }), B("file:modpacks", "Add a downloaded file"), ...status(), T("PrismLauncher installs modpacks itself, so it opens a window to confirm.")]),
  ];
}

function draw() {
  const n = s.instances.length;
  openclient.render({ title: s.view === "new" ? "New instance" : s.view === "instance" && s.cur ? s.cur.name : "", badge: n ? `${n} instance${n === 1 ? "" : "s"}` : "", tabs: homeTabs(), tiles: s.cur ? { [s.cur.key]: instanceTabs(s.cur) } : {} });
  // Get the version lists in the background, so the Version tab is ready when you open it.
  const id = s.cur && s.cur.key + s.cur.want.from;
  if (id && !s.busy && prepared !== id) { prepared = id; settle(s.cur.want).then(draw, () => {}); }
}
let prepared = "";

// ------------------------------------------------------------------ actions

async function openInstance(key) {
  if (s.cur?.key !== key) { s.cur = null; if (s.shop?.kind !== "modpacks") s.shop = null; }
  await loadInstance(key);
  s.view = "instance";
  await recognize(s.cur);
}
/** Deleting: OpenClient itself asks if you're sure. False means you changed your mind. */
const remove = (c, ...paths) => call("fs.delete", { root: c.root, paths });
/** A mod or pack, with PrismLauncher's note about it. False if you changed your mind. */
const removeItem = (c, kind, i) => remove(c, place(c, kind, i.file), ...(i.from ? [place(c, kind, `.index/${i.from.slug}`)] : []));

openclient.on("action", ({ id, item, value, action, open, tile }) => {
  const [what, arg = ""] = id.split(/:(.*)/s), c = s.cur;
  switch (what) {
    // Start screen
    case "home": s.view = "home"; s.shop = null; s.error = s.note = ""; return work("Reading instances...", loadHome);
    case "install": return work("", installApp);
    case "reload": return work("Reading instances...", loadHome);
    case "new": s.view = "new"; s.fresh = { name: "", version: "", loader: "", loaderVersion: "" }; return work("Getting the list of versions...", () => settle(s.fresh));
    case "create": return work("Making your instance...", create);
    case "instance":
      if (action === "edit") return work("Opening...", async () => { await openInstance(item); await call("ui.show", { tab: "instances" }); });
      if (action === "pin") return work("", () => togglePin(item));
      return work("Starting...", () => start(s.instances.find((x) => x.key === item)));

    // Version and loader, for a new instance or an existing one
    case "w": {
      const w = s.view === "new" && !tile ? s.fresh : c.want;
      w[arg] = arg === "loader" && value === "none" ? "" : value;
      return arg === "name" ? draw() : work("Looking up versions...", () => settle(w));
    }
    case "snapshots": s.snapshots = value; return draw();
    case "applyversion": return work("Changing the version...", () => changeVersion(c));

    // Shops
    case "browse": return work("Searching...", () => openShop(arg));
    case "file": return work("Choose a file...", () => addFile(arg));
    case "shop":
      if (arg === "close") { s.shop = null; s.note = s.error = ""; return draw(); }
      if (arg === "source") { s.shop.source = value; s.shop.hits = []; return work("Searching...", search); }
      if (arg === "search") { s.shop.query = value; return work("Searching...", search); }
      if (arg === "more") return work("Searching...", () => search(true));
      if (arg === "file") return work("Choose a file...", () => addFile(s.shop.kind));
      if (arg === "key") return work("", () => call("ui.openUrl", { url: "https://console.curseforge.com/" }));
      return work("", () => call("ui.openUrl", { url: `https://www.curseforge.com/minecraft/search?${new URLSearchParams({ class: KINDS[s.shop.kind].slug, ...(s.shop.kind === "mods" ? { version: c.version } : {}) })}` }));
    case "hit": {
      const hit = s.shop.hits.find((h) => h.id === item);
      if (action === "page") return work("", () => call("ui.openUrl", { url: SHOPS[s.shop.source].page(s.shop.kind, item, hit) }));
      if (action === "remove") return work("Removing...", async () => {
        const { kind } = s.shop, i = installed(s.shop, item);
        if (!i || !(await removeItem(c, kind, i))) return;
        await loadInstance(c.key, kind);
        s.note = `${hit.title} is removed.`;
      });
      return work(`Installing ${hit.title}...`, () => getHit(item));
    }

    case "vt": return tweakAction(c, arg, { item, value, open });

    // Mods, packs, shaders
    case "check": return work("Checking...", () => checkUpdates(c, arg));
    case "updateall": return work("Updating...", () => update(c, arg, c[arg].filter((i) => c.updates[`${arg}/${i.plain}`])));
    case "missing": return work("Downloading...", () => getMissing(c, arg));
    case "item": {
      const i = c[arg].find((x) => x.file === item);
      if (action === "update") return work("Updating...", () => update(c, arg, [i]));
      return work(action === "delete" ? "Deleting..." : "", async () => {
        if (action === "delete") {
          if (!(await removeItem(c, arg, i))) return;
        } else await call("fs.rename", { root: c.root, from: place(c, arg, i.file), to: place(c, arg, i.on ? `${i.plain}.disabled` : i.plain) });
        await loadInstance(c.key, arg);
      });
    }

    // Worlds, servers, screenshots
    case "world": {
      const w = c.worlds.find((x) => x.id === item);
      if (value !== undefined) return work("", async () => { await call("backup.choose", { item: w.item.id, on: value }); await loadInstance(c.key, "worlds"); });
      if (action === "folder") return work("", () => call("ui.openFolder", { root: c.root, path: w.path }));
      if (action === "delete") return work("Deleting...", async () => { if (await remove(c, w.path)) await loadInstance(c.key, "worlds"); });
      return work("Starting...", () => start(c, "--world", w.id));
    }
    case "server":
      if (arg === "add") return work("Saving...", async () => {
        const { name = "", ip = "" } = c.newServer ?? {};
        if (!ip.trim()) throw new Error("Fill in the address of the server.");
        await changeServers(c, (l) => l.push(new Map([["name", { t: 8, v: name.trim() || ip.trim() }], ["ip", { t: 8, v: ip.trim() }]])));
        s.cur.newServer = {};
      });
      if (arg) { c.newServer = { ...c.newServer, [arg]: value }; return draw(); }
      if (action === "remove") return work("Saving...", () => changeServers(c, (l) => l.splice(Number(item), 1)));
      return work("Starting...", () => start(c, "--server", c.servers[item].ip));
    case "shot": return work("Deleting...", async () => { if (await remove(c, `${c.dir}/screenshots/${item}`)) await loadInstance(c.key, "shots"); });

    // The instance itself
    case "play": return work("Starting...", () => start(c));
    case "pin": return work("", () => togglePin(c.key));
    case "prismedit": return work("", () => call("process.launch", { args: [...(c.root === "other" ? ["--dir", "{other}/.."] : []), "--show", c.id] }));
    case "folder": return work("", async () => call("ui.openFolder", { root: c.root, path: !arg ? c.id : (await list(c.root, c.dir)).some((f) => f.name === arg) ? `${c.dir}/${arg}` : c.id }));
    case "deleteinstance": return work("Deleting...", async () => {
      if (!(await remove(c, c.id))) return;
      if (s.pinned.includes(c.key)) await call("library.unpin", { id: c.key });
      s.cur = null; s.view = "home";
      await loadHome();
      s.note = `${c.name} is deleted.`;
    });
    case "cfg": return work("Saving...", async () => {
      if (/Mem|Win/.test(arg) && !/^\d{2,6}$/.test(value.trim())) throw new Error("Fill in a whole number.");
      if (arg === "name" && !value.trim()) throw new Error("The name can't be empty.");
      await saveCfg(c, { [arg]: arg === "notes" ? value : value.trim() });
      if (arg !== "name") return;
      await loadHome();
      if (s.pinned.includes(c.key)) await call("library.pin", { id: c.key, title: s.cur.name, subtitle: `Minecraft ${loaderName(s.cur)}, in PrismLauncher`, artwork: "Minecraft", args: startArgs(s.cur) });
    });
    case "flag": return work("Saving...", () => saveCfg(c, { [arg]: value }));
    case "join": return work("Saving...", () => saveCfg(c, { JoinServerOnLaunch: !!value, JoinServerOnLaunchAddress: value }));
    case "log": c.log = value; return work("Reading...", async () => { c.logText = await readLog(c); });
    case "reloadlog": return work("Reading...", () => loadInstance(c.key, "logs"));
  }
});

const idle = async () => { while (s.busy) await new Promise((r) => setTimeout(r, 100)); };
/** You opened one of our tiles on the main page. */
openclient.on("open", async ({ tile }) => { await idle(); if (s.shop?.kind !== "modpacks" && s.cur?.key !== tile) s.shop = null; await work("Reading...", async () => { await loadInstance(tile); await recognize(s.cur); }); });
/** The app started or closed, or a key was filled in. */
openclient.on("refresh", async () => {
  await idle(); // don't skip it: "the game just started" often arrives while we're still starting it
  await loadHome();
  if (s.cur) await loadInstance(s.cur.key).catch(() => {});
  if (s.refused && !s.keys.curseforge) { s.refused = false; s.error = ""; }
  if (s.shop?.source === "curseforge" && s.keys.curseforge && !s.shop.hits.length) return work("Searching...", search);
  draw();
});

// Your internet came back or went away: the Vanilla Tweaks tab comes and goes with it.
for (const e of ["online", "offline"]) globalThis.addEventListener?.(e, () => {
  for (const t of Object.values(tweaking)) t.stale = true;
  if (s.cur?.tweaks) void getTweakLists(s.cur.key, s.cur.version);
});

work("Reading instances...", loadHome);
