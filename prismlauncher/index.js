// PrismLauncher inside OpenClient.
//
// This file contains no code from PrismLauncher. It only does what you could do by hand too:
//   - read the small text files that describe your instances,
//   - start PrismLauncher with its documented command line options (--launch, --show, --import),
//   - download mods from Modrinth into an instance's "mods" folder.
//
// "openclient" is the bridge that OpenClient gives every module. See docs/side-repos.md in OpenClient.

const API = "https://api.modrinth.com/v2";
const PACK = "pack"; // the choice "modpacks" in the Browse tab; the other choices are instances
const LOADERS = {
  "net.fabricmc.fabric-loader": ["fabric", "Fabric"], "org.quiltmc.quilt-loader": ["quilt", "Quilt"],
  "net.neoforged": ["neoforge", "NeoForge"], "net.minecraftforge": ["forge", "Forge"],
};

/** Everything the screen depends on. Change it, then call draw(). */
const s = { instances: [], picked: "", mods: [], target: PACK, query: "", hits: null, busy: "", error: "", missing: [], pinned: [] };

const call = openclient.call;
/** Shows a message while something runs, and the error if it fails. */
async function work(text, job) {
  s.busy = text; s.error = ""; draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const json = async (url) => JSON.parse(await call("net.fetch", { url }));

// ------------------------------------------------------------------ reading instances

/** Lines like name=My Pack */
function readCfg(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}

const hours = (sec) => (sec < 60 ? "not played yet" : sec < 3600 ? `${Math.round(sec / 60)} min played` : `${(sec / 3600).toFixed(1)} hours played`);

async function readInstance(root, id) {
  try {
    const cfg = readCfg(await call("fs.readText", { root, path: `${id}/instance.cfg` }));
    const x = { root, id, key: `${root}/${id}`, name: cfg.name || id, played: Number(cfg.totalTimePlayed) || 0, last: Number(cfg.lastLaunchTime) || 0, version: "", loader: "", loaderName: "", dir: "" };
    try {
      for (const c of JSON.parse(await call("fs.readText", { root, path: `${id}/mmc-pack.json` })).components ?? []) {
        if (c.uid === "net.minecraft") x.version = c.version ?? "";
        if (LOADERS[c.uid]) [x.loader, x.loaderName] = LOADERS[c.uid];
      }
    } catch {} // an instance that was never started may not have this file yet
    const names = ((await call("fs.list", { root, path: id })) ?? []).filter((f) => f.dir).map((f) => f.name);
    x.dir = names.includes("minecraft") ? "minecraft" : ".minecraft";
    return x;
  } catch { return null; } // a folder without instance.cfg isn't an instance
}

async function load() {
  const found = [];
  for (const root of ["instances", "other"]) {
    for (const f of (await call("fs.list", { root, path: "" })) ?? []) {
      if (f.dir && !/^[._]/.test(f.name)) { const x = await readInstance(root, f.name); if (x) found.push(x); }
    }
  }
  // Is OpenClient's PrismLauncher using the usual folder? Then both names lead to the same instances.
  const own = new Set(found.filter((x) => x.root === "instances").map((x) => `${x.id}|${x.played}|${x.last}`));
  s.instances = found.filter((x) => x.root === "instances" || !own.has(`${x.id}|${x.played}|${x.last}`)).sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  if (!s.instances.some((i) => i.key === s.picked)) s.picked = s.instances[0]?.key ?? "";
  if (s.target !== PACK && !s.instances.some((i) => i.key === s.target)) s.target = PACK;
  s.pinned = await call("library.pins", { ids: s.instances.map((i) => i.key) });
  await loadMods();
}

/** Puts an instance on OpenClient's main page, or takes it away. */
async function togglePin(key) {
  const i = s.instances.find((x) => x.key === key);
  if (s.pinned.includes(key)) await call("library.unpin", { id: key });
  else await call("library.pin", { id: key, title: i.name, subtitle: `Minecraft ${kind(i)}, in PrismLauncher`, args: startArgs(i) });
  s.pinned = await call("library.pins", { ids: s.instances.map((x) => x.key) });
}

// ------------------------------------------------------------------ mods

const current = () => s.instances.find((i) => i.key === s.picked);

/** PrismLauncher keeps a small file per mod with its name and where it came from. */
function readIndex(text) {
  const get = (k) => text.match(new RegExp(`^\\s*${k}\\s*=\\s*(['"])(.*?)\\1\\s*$`, "m"))?.[2] ?? "";
  return { file: get("filename"), name: get("name"), url: get("url"), format: get("hash-format"), hash: get("hash") };
}

async function loadMods() {
  const i = current();
  s.mods = []; s.missing = [];
  if (!i) return;
  const base = `${i.id}/${i.dir}/mods`;
  const list = async (path) => (await call("fs.list", { root: i.root, path }).catch(() => null)) ?? [];
  const files = (await list(base)).filter((f) => !f.dir && /\.jar(\.disabled)?$/i.test(f.name)).map((f) => f.name);
  const index = [];
  for (const f of await list(`${base}/.index`)) {
    if (f.name.endsWith(".pw.toml")) index.push(readIndex(await call("fs.readText", { root: i.root, path: `${base}/.index/${f.name}` })));
  }
  s.mods = files.map((file) => {
    const on = !file.endsWith(".disabled"), plain = file.replace(/\.disabled$/, "");
    return { file, on, name: index.find((x) => x.file === plain)?.name || plain.replace(/\.jar$/i, "") };
  }).sort((a, b) => a.name.localeCompare(b.name));

  // After restoring a backup, the lists are there but the mods aren't. Both kinds can be downloaded again.
  if (i.root !== "instances") return;
  const have = new Set(files.map((f) => f.replace(/\.disabled$/, "")));
  const add = (m) => { if (m.path && !have.has(m.file)) { have.add(m.file); s.missing.push(m); } };
  for (const x of index) add({ file: x.file, name: x.name, url: x.url, sha512: x.format === "sha512" ? x.hash : undefined, path: x.file && `${base}/${x.file}` });
  for (const f of await call("files.list")) {
    if (!f.here && f.path.startsWith(`${base}/`)) add({ file: f.path.slice(base.length + 1), name: f.ref?.name ?? f.path, url: f.url, sha512: f.ref?.sha512, path: f.path, ref: f.ref });
  }
}

async function toggleMod(file) {
  const i = current(), base = `${i.id}/${i.dir}/mods`;
  await call("fs.rename", { root: i.root, from: `${base}/${file}`, to: `${base}/${file.endsWith(".disabled") ? file.replace(/\.disabled$/, "") : `${file}.disabled`}` });
  await loadMods();
}

async function getMissing() {
  const manual = [];
  for (const m of s.missing) {
    if (!m.url?.startsWith("https://cdn.modrinth.com/")) { manual.push(m.name || m.file); continue; }
    await call("fs.download", { url: m.url, root: "instances", path: m.path, sha512: m.sha512, ref: m.ref ?? { name: m.name, sha512: m.sha512 } });
  }
  await loadMods();
  if (manual.length) throw new Error(`These don't come from Modrinth, so get them in PrismLauncher itself: ${manual.join(", ")}`);
}

// ------------------------------------------------------------------ Modrinth

async function search() {
  const i = s.instances.find((x) => x.key === s.target);
  const facets = i ? [["project_type:mod"], [`versions:${i.version}`], ...(i.loader ? [[`categories:${i.loader}`]] : [])] : [["project_type:modpack"]];
  const q = new URLSearchParams({ query: s.query, facets: JSON.stringify(facets), index: s.query ? "relevance" : "downloads", limit: "30" });
  s.hits = (await json(`${API}/search?${q}`)).hits.map((h) => ({ id: h.project_id, title: h.title, text: `${h.description} · by ${h.author} · ${Number(h.downloads).toLocaleString()} downloads` }));
}

const mainFile = (v) => v.files.find((f) => f.primary) ?? v.files[0];

async function installPack(id) {
  const [v] = await json(`${API}/project/${encodeURIComponent(id)}/version`);
  const file = v && mainFile(v);
  if (!file) throw new Error("This modpack has no download.");
  await call("process.launch", { args: ["--import", file.url] }); // PrismLauncher shows its own window to confirm
}

/** Installs a mod plus the mods it needs. Skips what's already there. */
async function installMod(id, inst, done = new Set()) {
  if (done.has(id)) return;
  done.add(id);
  const q = new URLSearchParams({ game_versions: JSON.stringify([inst.version]), ...(inst.loader ? { loaders: JSON.stringify([inst.loader]) } : {}) });
  const [v] = await json(`${API}/project/${encodeURIComponent(id)}/version?${q}`);
  if (!v) throw new Error(`There is no version for ${inst.loaderName || "Minecraft"} ${inst.version}.`);
  const file = mainFile(v), base = `${inst.id}/${inst.dir}/mods`;
  const name = file.filename.replace(/[\\/:*?"<>|]/g, "_");
  const there = ((await call("fs.list", { root: inst.root, path: base }).catch(() => null)) ?? []).map((f) => f.name.replace(/\.disabled$/, ""));
  if (!there.includes(name)) {
    await call("fs.download", { url: file.url, root: inst.root, path: `${base}/${name}`, sha512: file.hashes.sha512, ref: { name: v.name, project: id, version: v.id, sha512: file.hashes.sha512 } });
  }
  for (const d of v.dependencies ?? []) if (d.dependency_type === "required" && d.project_id) await installMod(d.project_id, inst, done);
}

// ------------------------------------------------------------------ starting

function play(key, how = "--launch") {
  return call("process.launch", { args: startArgs(s.instances.find((x) => x.key === key), how) });
}

function startArgs(i, how = "--launch") {
  // Instances of another PrismLauncher on this computer need to be told where they live.
  return [...(i.root === "other" ? ["--dir", "{other}/.."] : []), how, i.id];
}
const kind = (x) => [x.loaderName, x.version].filter(Boolean).join(" ");

// ------------------------------------------------------------------ screen

function draw() {
  const i = current();
  const status = [...(s.busy ? [{ type: "text", text: s.busy }] : []), ...(s.error ? [{ type: "text", text: `⚠ ${s.error}` }] : [])];
  const pick = (id, label, value, extra = [], list = s.instances) => ({ type: "select", id, label, value, options: [...extra, ...list.map((x) => ({ id: x.key, title: `${x.name} (${kind(x)})` }))] });
  // Only change mods where we're allowed to: in OpenClient's own PrismLauncher.
  const editable = s.instances.filter((x) => x.root === "instances");
  openclient.render({
    badge: s.instances.length ? `${s.instances.length} instance${s.instances.length === 1 ? "" : "s"}` : "",
    tabs: [
      { id: "instances", title: "Instances", blocks: [
        ...status,
        ...(s.instances.length ? [] : [{ type: "text", text: "No instances yet. Find a modpack in the Browse tab, or press Launch and make one in PrismLauncher. You need to sign in there with your Microsoft account once." }]),
        { type: "list", id: "instance", items: s.instances.map((x) => ({ id: x.key, title: x.name, subtitle: `${kind(x)} · ${hours(x.played)}${x.root === "other" ? " · from your other PrismLauncher" : ""}`, action: "Play", more: [{ id: "pin", label: s.pinned.includes(x.key) ? "Remove from main page" : "Add to main page" }, { id: "mods", label: "Mods" }, { id: "edit", label: "Edit" }] })) },
        { type: "button", id: "reload", label: "Refresh" },
      ] },
      { id: "mods", title: "Mods", blocks: [
        ...status,
        ...(i ? [pick("pick", "Instance", s.picked)] : [{ type: "text", text: "Make an instance first." }]),
        ...(s.missing.length ? [{ type: "text", text: `${s.missing.length} mods aren't on this computer yet, for example because you restored a backup.` }, { type: "button", id: "missing", label: `Download ${s.missing.length} missing mods` }] : []),
        ...(i && !s.mods.length ? [{ type: "text", text: "This instance has no mods." }] : []),
        ...(i?.root === "instances" ? s.mods.slice(0, 90).map((m) => ({ type: "toggle", id: `mod:${m.file}`, label: m.name, value: m.on })) : [{ type: "list", id: "readonly", items: s.mods.map((m) => ({ id: m.file, title: m.name, subtitle: m.on ? "On" : "Off" })) }]),
      ] },
      { id: "browse", title: "Browse Modrinth", blocks: [
        pick("target", "Look for", s.target, [{ id: PACK, title: "Modpacks" }], editable.filter((x) => x.version)),
        { type: "input", id: "search", label: s.target === PACK ? "Search modpacks" : "Search mods", value: s.query },
        ...status,
        ...(s.hits ? [] : [{ type: "button", id: "popular", label: "Show the most popular" }]),
        ...(s.hits && !s.hits.length ? [{ type: "text", text: "Nothing found." }] : []),
        { type: "list", id: "hit", items: (s.hits ?? []).map((h) => ({ id: h.id, title: h.title, subtitle: h.text, action: "Install" })) },
      ] },
    ],
  });
}

openclient.on("action", async ({ id, item, value, action }) => {
  if (s.busy) return;
  if (id === "instance") {
    if (action === "mods") { s.picked = item; return work("Reading mods...", loadMods); }
    if (action === "pin") return work("", () => togglePin(item));
    return work("Starting...", () => play(item, action === "edit" ? "--show" : "--launch"));
  }
  if (id === "reload") return work("Reading instances...", load);
  if (id === "pick") { s.picked = value; return work("Reading mods...", loadMods); }
  if (id === "missing") return work("Downloading mods...", getMissing);
  if (id.startsWith("mod:")) return work("", () => toggleMod(id.slice(4)));
  if (id === "target") { s.target = value; s.hits = null; return work("Searching...", search); }
  if (id === "search") { s.query = value; return work("Searching...", search); }
  if (id === "popular") return work("Searching...", search);
  if (id === "hit") {
    const title = s.hits.find((h) => h.id === item)?.title;
    if (s.target === PACK) return work(`Sending ${title} to PrismLauncher...`, () => installPack(item));
    return work(`Installing ${title}...`, async () => { await installMod(item, s.instances.find((x) => x.key === s.target)); await loadMods(); });
  }
});
openclient.on("refresh", () => { if (!s.busy) load().then(draw); });
work("Reading instances...", load);
