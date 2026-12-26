// Plugins and parks for OpenRCT2, from four community sites.
//
//   openrct2plugins.org  a directory of plugins. The plugins themselves are on GitHub.
//   nedesigns.com        New Element. Its website uses a public data service, and so do we.
//   rctgo.com            RCTgo. Its robots.txt asks robots that go through a whole site to skip the download links. So we
//                        only use one when you press Download, for that one file, and never for a whole list at once.
//   rctspace.com         RCTSpace keeps the downloads of RCT*Mart: scenery, scenarios, tracks and parks from the 2000s.
//                        Its site is plain pages with a table on them, so we read those tables.
//
// You can also make your own ride music, scenery groups and palettes, like on goes.rctspace.com. That happens on this
// computer: nothing is sent to a site.
//
// We only load a page when you ask for it, one at a time.

const PLUGINS = "https://openrct2plugins.org", NE = "https://api.nedesigns.com", RCTGO = "https://rctgo.com", SPACE = "https://rctmart.rctspace.com";
const PARK_TYPES = ["park", "sv6", "sc6", "sv4", "sc4"];
/** Which folder of OpenRCT2 every file type belongs in. A pack can have all of them. */
const PLACES = { dat: "objects", pob: "objects", parkobj: "objects", sc6: "scenarios", sc4: "scenarios", sv6: "parks", sv4: "parks", park: "parks", td6: "tracks", td4: "tracks" };
const RCTGO_KINDS = { parks: "Parks", scenarios: "Scenarios", tracks: "Tracks", "custom-scenery": "Scenery" };
/** The departments of RCT*Mart. Trainers & Utilities is left out: those are Windows programs. */
const DEPARTMENTS = Object.entries({
  uces: "UCES - User Created Expansion Set", jurassicpark: "Jurassic Park", harrypotter: "Harry Potter", lordoftherings: "Lord of the Rings", disneyland: "Disneyland", wizardofoz: "The Room of Oz",
  midwestboyinla: "MidwestBoyInLA's Castle", rct2nut: "RCT2nut's Treehouse", spunknit: "Spunknit's Coaster Corner", tonks: "Tonks' Landscaping Emporium", citytrader: "Citytrader's Parks",
  fisherman: "Fisherman's Wharf", ilgmk: "Ilgmk's Classic Movie Collection", methusalem: "Methusalem's Storage", mokie: "Mokie's Market", outhouse: "The Outhouse", rnrmontux: "RNRMontuX's Domain",
  thevelvetfoxx: "The Velvetfoxx's Pad", staff: "Staff Projects", lostandfound: "Lost and Found",
}).map(([id, title]) => ({ id, title }));

/** Everything the screen depends on. Change it, then call draw(). */
const s = {
  busy: "", error: "", note: "", files: [],
  plugins: { sort: "rating", query: "", page: 0, more: false, list: null },
  ne: { sort: "popular", query: "", page: 1, more: false, list: null },
  rctgo: { kind: "parks", game: "openrct2", sort: "date", page: 1, list: null },
  space: { sort: "uces", page: 1, more: false, list: null },
  /** What is open under a chevron: "ne|<park>" -> { text, images }. */
  open: {},
  /** Can this version of OpenClient spread one download over several folders? */
  spread: false,
  /** Can it also download from a link with only a number in it, like RCTgo has? */
  numbers: false,
};

const call = openclient.call;
async function work(text, job) {
  s.busy = text; s.error = ""; s.note = ""; draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const page = async (url) => new DOMParser().parseFromString(await call("net.fetch", { url }), "text/html");
const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";
const safeName = (n) => n.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").slice(0, 80) || "park";
const loadFiles = async () => { s.files = (await call("files.list")).filter((f) => f.root !== "workshop"); };

const pic = (url) => (/^https:/.test(url ?? "") ? { url } : null);
/** Descriptions can have HTML in them. This keeps only the words. */
const plain = (html) => new DOMParser().parseFromString(String(html ?? "").replace(/<br\s*\/?>|<\/p>/gi, "\n"), "text/html").body.textContent.replace(/\n{3,}/g, "\n\n").trim();
const shot = (id, title, small, large) => ({ id, title, image: pic(small), full: pic(large ?? small) });

// ------------------------------------------------------------------ openrct2plugins.org

async function loadPlugins() {
  const p = s.plugins, q = new URLSearchParams(p.query ? { search: p.query } : { sort: p.sort });
  if (p.page) q.set("p", p.page);
  const doc = await page(`${PLUGINS}/list/?${q}`);
  p.list = [...doc.querySelectorAll(".list-item")].map((el) => ({
    path: el.querySelector('a[href*="/plugin/"]')?.getAttribute("href") ?? "",
    title: text(el.querySelector("h4")), about: text(el.querySelector(".description")), by: text(el.querySelector('a[href*="/user/"]')),
    stars: text(el.querySelector(".fa-star")?.parentElement),
  })).filter((x) => x.path.startsWith("/plugin/"));
  p.more = [...doc.querySelectorAll('a[href*="p="]')].some((a) => Number(new URLSearchParams(a.getAttribute("href").split("?")[1]).get("p")) > p.page);
}

/** The GitHub repo ("owner/name") that a plugin's page links to. */
async function repoOf(path) {
  const doc = await page(PLUGINS + path);
  const links = [...doc.querySelectorAll('a[href^="https://github.com/"]')].map((a) => a.getAttribute("href"));
  const get = links.find((l) => /\/releases\/latest\/?$/.test(l));
  const repo = get?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases/)?.[1];
  if (!repo) throw new Error("This plugin has no download on GitHub. Open its page to see how to get it.");
  return repo;
}

async function latest(repo) {
  const r = JSON.parse(await call("net.fetch", { url: `https://api.github.com/repos/${repo}/releases/latest` }).catch(() => "{}"));
  const file = r.assets?.find((a) => /\.js$/i.test(a.name)) ?? r.assets?.find((a) => /\.zip$/i.test(a.name));
  if (!file) throw new Error("This plugin has no release that OpenClient can install. Open its page to see how to get it.");
  return { tag: r.tag_name, url: file.browser_download_url, sha256: file.digest?.startsWith("sha256:") ? file.digest.slice(7) : undefined };
}

async function installPlugin(repo, title) {
  const v = await latest(repo);
  const before = s.files.filter((f) => f.ref?.repo === repo);
  // A folder per plugin, so an update replaces the old file instead of loading both.
  const paths = await call("fs.download", { url: v.url, sha256: v.sha256, root: "plugins", path: `OpenClient/${safeName(repo.replace("/", "-"))}`, unpack: ["js"], ref: { kind: "plugin", repo, title, tag: v.tag } });
  for (const f of before) if (!paths.includes(f.path)) await call("fs.remove", { root: f.root, path: f.path });
  await loadFiles();
  s.note = `${title} ${v.tag} is installed. OpenRCT2 loads it the next time it starts.`;
}

// ------------------------------------------------------------------ New Element

async function loadNe() {
  const n = s.ne, q = new URLSearchParams({ sort: n.sort, page: n.page, filterStage: "released", ...(n.query ? { filterName: n.query } : {}) });
  const r = JSON.parse(await call("net.fetch", { url: `${NE}/parks?${q}` }));
  n.list = r.parks.map((p) => ({ stub: p.stub, title: p.name, file: p.hasFile, image: pic(p.thumbnailUrl || p.logoUrl), about: [p.game, p.creators?.map((c) => c.username).join(", "), p.dateTs && new Date(p.dateTs * 1000).getFullYear()].filter(Boolean).join(" · ") }));
  n.more = r.pagination.currentPage < r.pagination.numPages;
}

async function installNe(stub) {
  const { park, creators } = JSON.parse(await call("net.fetch", { url: `${NE}/park/${encodeURIComponent(stub)}` }));
  if (!park.fileUrl) throw new Error("This park has no download.");
  const by = creators?.map((c) => c.user?.username).filter(Boolean).join(", ");
  await call("fs.download", { url: encodeURI(decodeURI(park.fileUrl)), root: "parks", path: `New Element/${safeName(park.name)}`, unpack: PARK_TYPES, ref: { kind: "ne", stub, title: park.name, by } });
  await loadFiles();
  s.note = `${park.name} is in My downloads.`;
}

async function aboutNe(stub) {
  const { park, creators, aerials, recentScreenshots } = JSON.parse(await call("net.fetch", { url: `${NE}/park/${encodeURIComponent(stub)}` }));
  const by = creators?.map((c) => c.user?.username).filter(Boolean).join(", ");
  return {
    text: [by && `By ${by}`, plain(park.description)].filter(Boolean).join("\n"),
    images: [
      ...(park.heroImageUrl ? [shot("hero", "Banner", park.heroImageUrl)] : []), ...(park.logoUrl ? [shot("logo", "Logo", park.logoUrl)] : []),
      ...(aerials ?? []).map((a) => shot(`a${a.id}`, "The whole park", a.aerialUrl)), ...(recentScreenshots ?? []).map((x) => shot(`s${x.id}`, x.title, x.thumbnailUrl, x.imageUrl)),
    ].filter((x) => x.image),
  };
}

// ------------------------------------------------------------------ RCTgo

async function loadRctgo() {
  const x = s.rctgo, plain = x.sort === "date" && x.page === 1;
  const url = `${RCTGO}/downloads/${x.kind}/${x.game}${plain ? "" : `/sort/${x.sort}/desc/${x.page}`}`;
  const seen = new Map();
  for (const a of (await page(url)).querySelectorAll('a[href*="/downloads/view/"]')) {
    const link = new URL(a.getAttribute("href"), RCTGO).href.split("#")[0], img = a.querySelector("img[data-src]"), old = seen.get(link) ?? {};
    // The visible name is cut off when it's long. The picture has all of it.
    const title = img?.getAttribute("alt") || a.getAttribute("title") || text(a.querySelector(".browse__item__title") ?? a);
    seen.set(link, { title: old.title || title, by: old.by || text(a.querySelector(".browse__item__author")), image: old.image ?? pic(img?.getAttribute("data-src")) });
  }
  s.rctgo.list = [...seen].map(([link, x]) => ({ ...x, link, title: x.title || decodeURIComponent(link.split("/").pop()).replace(/\.\d+$/, "").replace(/-/g, " ") }));
}

/** One file, because you pressed Download for it. The number at the end of a page's address is also the number of its file. */
async function installRctgo(link, title) {
  const number = link.match(/\.(\d+)$/)?.[1];
  if (!number) throw new Error("This page has no download that OpenClient knows. Open the page instead.");
  let files;
  try { files = await call("fs.download", { url: `${RCTGO}/downloads/download/${number}`, root: "parks", path: `RCTgo/${safeName(title)}`, roots: PLACES, ref: { kind: "rctgo", id: link, title } }); }
  catch (e) { throw new Error(`${e.message} You can still open its page, download it there, and use "Add a downloaded file".`); }
  await loadFiles();
  s.note = found(title, files, "RCTgo");
}

async function aboutRctgo(link) {
  const doc = await page(link);
  return {
    text: text(doc.querySelector(".download__description")),
    images: [...doc.querySelectorAll('a[rel="screenshots"]')].map((a, i) => { const img = a.querySelector("img[data-src]"); return shot(String(i), a.getAttribute("title"), img?.getAttribute("data-src-retina") || img?.getAttribute("data-src") || a.href, a.href); }).filter((x) => x.image),
  };
}

// ------------------------------------------------------------------ RCTSpace

async function loadSpace() {
  const x = s.space, at = `${SPACE}/downloads/${x.sort}.php?pageno=${x.page}`, doc = await page(at);
  x.list = [...doc.querySelectorAll("tr")].flatMap((row) => {
    // Name, description, picture, size, download. The button for the download is a picture too.
    const [name, about, picture, size, get] = row.cells, link = get?.querySelector("a[href]")?.getAttribute("href");
    if (row.cells.length !== 5 || !link || !get.querySelector('img[src*="checkout"]')) return [];
    if (/\.exe/i.test(size.textContent)) return []; // an installer for Windows. The same files are there as a zip.
    name.querySelectorAll("br").forEach((b) => b.replaceWith(" - "));
    const url = new URL(link, at), large = picture.querySelector("a[href]")?.getAttribute("href").match(/popImage\('(\/[^']+)'\)/)?.[1], small = picture.querySelector("img")?.getAttribute("src");
    const title = text(name).replace(/^UCES - (UCES - )?/, "UCES - ");
    return [{ id: url.pathname, title, about: text(about), size: text(size).replace(/ ZIP file/i, ""), rct3: /rct\s*3/i.test(title), file: url.origin === SPACE && /\.zip$/i.test(url.pathname),
      small: small && new URL(small, at).href, large: large && new URL(large, at).href }];
  });
  x.more = Number(doc.body.textContent.match(/Page \d+ of (\d+)/)?.[1] ?? 1) > x.page;
}

const count = (n, one, many) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
/** "461 scenery objects, 17 scenarios, 195 tracks" */
const contents = (files) => { const n = (root) => files.filter((f) => f.root === root).length; return [...count(n("objects"), "scenery object", "scenery objects"), ...count(n("scenarios"), "scenario", "scenarios"), ...count(n("parks"), "park", "parks"), ...count(n("tracks"), "track", "tracks")].join(", "); };

async function installSpace(id, title) {
  if (!s.spread) throw new Error("Update OpenClient first. This version can't install packs yet.");
  const folder = safeName(decodeURIComponent(id.split("/").pop()).replace(/\.zip$/i, ""));
  const files = await call("fs.download", { url: SPACE + id, root: "objects", path: `RCTSpace/${folder}`, roots: PLACES, ref: { kind: "rctspace", id, title } });
  await loadFiles();
  s.note = found(title, files, "RCTSpace");
}

/** Where you find it in the game. */
function found(title, files, folder) {
  const has = (root) => files.some((f) => f.root === root);
  const where = [has("objects") && "scenery under Object Selection", has("scenarios") && "scenarios under New Game", has("tracks") && "tracks when you build that ride", has("parks") && `parks under Load Game > ${folder}`].filter(Boolean);
  return `${title} is installed: ${contents(files)}. In OpenRCT2 you find ${where.join(", ")}.`;
}

// ------------------------------------------------------------------ what you have

/** One line per download, even if it came with several files. */
function groups() {
  const g = new Map();
  for (const f of s.files) { const k = f.ref?.repo ?? f.ref?.stub ?? f.ref?.id ?? f.path; if (!g.has(k)) g.set(k, { key: k, ...f.ref, files: [] }); g.get(k).files.push(f); }
  return [...g.values()].sort((a, b) => String(a.title).localeCompare(String(b.title)));
}
const again = (g) => (g.kind === "plugin" ? installPlugin(g.repo, g.title) : g.kind === "rctspace" ? installSpace(g.id, g.title) : g.kind === "rctgo" ? installRctgo(g.id, g.title) : installNe(g.stub));

/** The park or scenario to start. A pack with more than one has no button for that: you choose in the game. */
function toPlay(g) {
  const all = g?.files.filter((f) => f.here && (f.root === "parks" || f.root === "scenarios")) ?? [];
  return g?.kind === "ne" || all.length === 1 ? all[0] : undefined;
}

async function remove(files) {
  const roots = new Map();
  for (const f of files) roots.set(f.root, [...(roots.get(f.root) ?? []), f.path]);
  for (const [root, paths] of roots) {
    if (s.spread) await call("fs.remove", { root, paths });
    else for (const path of paths) await call("fs.remove", { root, path });
  }
}

/** Opens or closes the details of one line. What we already have doesn't load again. */
async function toggle(list, item, on) {
  const key = `${list}|${item}`;
  if (!on) { delete s.open[key]; return draw(); }
  s.open[key] = { text: "Loading...", images: [] }; draw();
  let found;
  try {
    if (list === "f:file") found = await aboutFile(item);
    else if (list === "spacepack") { const x = s.space.list.find((y) => y.id === item); found = { text: x.about, images: x.small || x.large ? [shot("1", x.title, x.large ?? x.small)] : [] }; }
    else if (list === "m:pick") found = await aboutObject(mk.inFolder.find((o) => o.id === item));
    else found = await (list === "nepark" ? aboutNe : aboutRctgo)(item);
    if (!found.text && !found.images.length) found.text = "The site has no pictures or description of this one.";
  } catch (e) { found = { text: `⚠ ${e.message}`, images: [] }; }
  if (s.open[key]) { s.open[key] = found; draw(); }
}

async function updatePlugins() {
  const done = [];
  for (const g of groups().filter((x) => x.kind === "plugin")) {
    if ((await latest(g.repo)).tag !== g.tag || g.files.some((f) => !f.here)) { await installPlugin(g.repo, g.title); done.push(g.title); }
  }
  s.note = done.length ? `Updated: ${done.join(", ")}` : "All plugins are up to date.";
}

// ------------------------------------------------------------------ make your own
//
// An object for OpenRCT2 is a zip with the name .parkobj. In it is object.json, which says what it is, and the pictures
// or music that go with it. Ours go in object/Own, and those are in your backup.

const OWN = "Own", DEFAULT_WATER = "https://raw.githubusercontent.com/OpenRCT2/objects/master/objects/rct2/water/rct2.water.wtrcyan.json";
const LANGUAGES = Object.entries({
  "ar-EG": "Arabic (Egypt)", "ca-ES": "Catalan", "da-DK": "Danish", "nl-NL": "Dutch", "en-US": "English (US)", "eo-ZZ": "Esperanto", "fi-FI": "Finnish", "fr-FR": "French", "de-DE": "German", "hu-HU": "Hungarian",
  "it-IT": "Italian", "ja-JP": "Japanese", "ko-KR": "Korean", "nb-NO": "Norwegian (Bokmål)", "pt-BR": "Portuguese (Brazil)", "ru-RU": "Russian", "zh-CN": "Simplified Chinese", "es-ES": "Spanish", "sv-SE": "Swedish", "zh-TW": "Traditional Chinese", "tr-TR": "Turkish",
}).map(([id, title]) => ({ id, title }));
const KINDS = { music: { title: "Ride music", id: "music" }, group: { title: "Scenery group", id: "scenery_group" }, palette: { title: "Palette", id: "water" } };
/** The kinds of scenery that can be in a group. The number is the one in old .dat files, with where its name starts. */
const SCENERY = { scenery_small: "Small scenery", scenery_large: "Large scenery", scenery_wall: "Wall", footpath_banner: "Banner", footpath_item: "Path item" };
const DAT = { 0: ["ride", 450], 5: ["footpath_legacy", 14], 7: ["scenery_group", 270], 8: ["park_entrance", 8], 1: ["scenery_small", 28], 2: ["scenery_large", 22], 3: ["scenery_wall", 14], 4: ["footpath_banner", 12], 6: ["footpath_item", 14], 9: ["water", 16] };
/** The palettes in a water object, with the number of their first color and what we call them. */
const PALETTES = { general: 10, "waves-0": 16, "waves-1": 32, "waves-2": 48, "sparkles-0": 80, "sparkles-1": 96, "sparkles-2": 112 };

const fresh = () => ({ name: "", names: {}, lang: "nl-NL", picture: null, tracks: [], merry: false, folder: "", inFolder: [], find: "", entries: [], colors: null, ducks: true, row: "all", shot: "", shotBytes: null });
s.make = { can: false, inside: false, paint: "", found: {}, what: "music", by: "", folders: [], shots: [], own: [], step: null, ...fresh() };
const mk = s.make;

const slug = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const toBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
/** In pieces, because a function can't take a million values at once. */
const toBase64 = (b) => { let t = ""; for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(t); };
const readBytes = async (root, path) => toBytes(await call("fs.readBytes", { root, path }));
const type = (name) => name.split(".").pop().toLowerCase();

/** Unpacks an object from the original game (.dat): 16 bytes about the file, 1 for how it's packed, 4 for the length. */
function openDat(b) {
  const len = new DataView(b.buffer, b.byteOffset).getUint32(17, true), src = b.subarray(21, 21 + len), how = b[16];
  const bad = () => { throw new Error("This .dat file is damaged."); };
  if (how === 0) return src;
  if (how === 3) return src.map((x, i) => { const n = (1 + 2 * i) % 8; return ((x >> n) | (x << (8 - n))) & 255; });
  if (how > 3) bad();
  let out = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i] & 128) { const n = 257 - src[i], x = src[++i]; for (let j = 0; j < n; j++) out.push(x); }
    else { const n = src[i] + 1; for (let j = 0; j < n; j++) out.push(src[++i]); }
  }
  if (how === 1) return Uint8Array.from(out);
  const from = out; out = [];
  for (let i = 0; i < from.length; i++) {
    if (from[i] === 255) { out.push(from[++i]); continue; }
    const at = out.length - 32 + (from[i] >> 3), n = (from[i] & 7) + 1;
    if (at < 0) bad();
    for (let j = 0; j < n; j++) out.push(out[at + j]);
  }
  return Uint8Array.from(out);
}

/** The names at `at`: a language, the text, a zero, and again. 255 = the end. English goes first. */
function datName(b, at) {
  let name = "";
  while (at < b.length && b[at] !== 255) {
    const language = b[at++], start = at;
    while (at < b.length && b[at]) at++;
    const t = new TextDecoder("windows-1252").decode(b.subarray(start, at++)).trim();
    if (t && (!name || language === 0)) name = t;
  }
  return { name, end: at + 1 };
}

/** What one object file is: { id, kind, title }. null = nothing for a scenery group. */
async function readObject(root, path) {
  if (type(path) === "parkobj") {
    const o = JSON.parse(await call("fs.readInside", { root, path, name: "object.json" }));
    return { id: o.id, kind: o.objectType, title: o.strings?.name?.["en-GB"] ?? o.id, json: o };
  }
  if (type(path) === "json") { const o = JSON.parse(await call("fs.readText", { root, path })); return { id: o.id, kind: o.objectType, title: o.strings?.name?.["en-GB"] ?? o.id, json: o }; }
  const b = await readBytes(root, path), known = DAT[b[0] & 15];
  if (b.length < 22 || !known) return null;
  const flags = new DataView(b.buffer).getUint32(0, true).toString(16).toUpperCase().padStart(8, "0"), code = String.fromCharCode(...b.subarray(4, 12));
  const inside = openDat(b), { name, end } = datName(inside, known[1]);
  return { id: `$DAT:${flags}|${code}`, kind: known[0], title: name || code.trim(), inside, end };
}

// ---- the pictures in an object
//
// The game keeps a picture as numbers from 0 to 255, and each number is a color in the palette. 0 = see-through.
// Three groups of 12 numbers are special: those are the colors that you choose yourself when you build. Like in the
// game's own list, we show them in red, yellow and brown.

const REMAP = [[243, 58], [202, 46], [46, 106]]; // the number that the group starts with, and the color we show instead
/** Number 243 to 254 in a PNG. Makers draw the first color that you can choose with these. They aren't in a palette. */
const FIRST = ["#2f2f2f", "#2f2f2f", "#57472f", "#6f332f", "#83372f", "#973f33", "#ab4333", "#bf4b2f", "#d34f2b", "#e75723", "#ff5f1f", "#ff7f27"];
const rgb = (c) => [1, 3, 5].map((j) => parseInt(c.slice(j, j + 2), 16));

/** `usual`: the game's own colors. `ramp`: the ones to draw with now. Both are [red, green, blue] for every number. */
let usual = null, ramp = null, asking = null;
const near = new Map();
const table = (list) => Array.from({ length: 256 }, (_, i) => rgb(i > 242 && i < 255 ? FIRST[i - 243] : list[i - 10] ?? "#000000"));
const colorsReady = () => (asking ??= loadColors());

async function loadColors() {
  if (!usual) {
    // We keep them, so this also works without internet the next time.
    const read = (t) => { const c = JSON.parse(t); if (!Array.isArray(c) || c.length !== 236) throw new Error("no colors"); return c; };
    let list = await call("fs.readText", { root: "workshop", path: "colors.json" }).then(read).catch(() => null);
    if (!list) {
      list = JSON.parse(await call("net.fetch", { url: DEFAULT_WATER })).properties.palettes.general.colours;
      await call("fs.writeText", { root: "workshop", path: "colors.json", text: JSON.stringify(list) }).catch(() => {});
    }
    usual = table(list);
  }
  ramp = usual;
  if (!mk.paint) return;
  try { ramp = table(fill((await readPalette("objects", mk.paint)).general.colours, 236)); }
  catch { mk.paint = ""; s.note = "Couldn't read that palette, so these are the game's own colors."; }
}

/** A PNG has real colors. This finds the number of one, like the game does: the same color, or else the closest. */
function numberOf(r, g, b) {
  const key = (r << 16) | (g << 8) | b;
  if (near.has(key)) return near.get(key);
  let best = 0, least = Infinity;
  for (let i = 10; i < 255; i++) {
    if (i >= 230 && i < 240) continue; // the moving water
    const [x, y, z] = usual[i], d = (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
    if (i > 242 && d) continue; // only when it's exactly that color
    if (d < least) { least = d; best = i; }
  }
  near.set(key, best);
  return best;
}

/** The number to show for number `n`, when you can choose the colors in `on` (first, second, third). */
function shown(n, on) {
  for (let k = 0; k < 3; k++) if (on[k] && n >= REMAP[k][0] && n < REMAP[k][0] + 12) return n - REMAP[k][0] + REMAP[k][1];
  return n;
}

/** The list of pictures at `at`: how many, how long, 16 bytes about each one, and then the pictures themselves. */
function sheet(b, at) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = v.getUint32(at, true), list = at + 8, data = list + n * 16;
  if (n > 50000 || data > b.length) throw new Error("The pictures in this file are damaged.");
  return { count: n, get(i, on) {
    if (!(i >= 0 && i < n)) return null;
    const h = list + i * 16, from = data + v.getUint32(h, true), w = v.getInt16(h + 4, true), height = v.getInt16(h + 6, true), packed = v.getUint16(h + 12, true) & 4;
    if (w <= 0 || height <= 0 || w > 1024 || height > 1024) return null;
    const px = new Uint8ClampedArray(w * height * 4);
    const put = (x, y, c) => { if (!c || x >= w) return; const p = (y * w + x) * 4, [r, g, bl] = ramp[shown(c, on)]; px[p] = r; px[p + 1] = g; px[p + 2] = bl; px[p + 3] = 255; };
    for (let y = 0; y < height; y++) {
      if (!packed) { for (let x = 0; x < w; x++) put(x, y, b[from + y * w + x]); continue; }
      // Packed: every line has pieces of "how many, from where, the colors". The last piece has 128 added to how many.
      if (from + y * 2 + 1 >= b.length) break;
      let p = from + v.getUint16(from + y * 2, true), last = false;
      while (!last && p + 1 < b.length) { const many = b[p] & 127, x = b[p + 1]; last = b[p] > 127; for (let j = 0; j < many; j++) put(x + j, y, b[p + 2 + j]); p += 2 + many; }
    }
    return { w, h: height, x: v.getInt16(h + 8, true), y: v.getInt16(h + 10, true), px };
  } };
}

/** Which picture the game shows for kinds that have no sides, and the ones it puts next to that: [picture, glass, right, down]. */
const LOOKS = {
  scenery_group: { base: 1 }, footpath_legacy: { base: 71, more: [[1, false, 53, 0]] }, park_entrance: { base: 1, more: [[-1, false, 32, 14], [1, false, 64, 30]] },
  footpath_surface: { base: 3, more: [[13, false, 32, -16], [5, false, 32, 16]] }, station: { more: [[4, false]] }, terrain_surface: { base: 1 }, terrain_edge: { base: 5 },
};

/** Where the pictures start in an old object, and what the game does with them. The parts before it differ per kind. */
function datPictures(o) {
  const b = o.inside, v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = o.end + 16, on = [false, false, false], extra = [], moves = false; // 16: the scenery group it was made for
  if (o.kind === "scenery_small") {
    const f = v.getUint32(6, true), has = (n) => !!((f >>> n) & 1);
    on = [has(10), has(10) && has(19), false]; moves = has(4);
    if (has(9)) extra.push([4, true]);
    if (has(7)) extra.push([4, false]);
    if (has(15)) { at++; while (at < b.length && b[at] !== 255) at++; at++; }
  } else if (o.kind === "scenery_large") {
    on = [true, true, false]; moves = !!(b[7] & 8);
    if (b[7] & 4) at += 1038; // letters for a sign
    while (at + 1 < b.length && v.getUint16(at, true) !== 0xffff) at += 9;
    at += 2;
  } else if (o.kind === "scenery_wall") {
    on = [true, !!(b[7] & 64), !!(b[7] & 128)];
    if (b[7] & 2) extra.push([6, true]); else if (b[7] & 16) extra.push([1, false]);
  } else if (o.kind === "footpath_banner") { on = [true, false, false]; extra.push([1, false]); }
  else if (o.kind === "scenery_group") { at = o.end; while (at < b.length && b[at] !== 255) at += 16; at++; on = [true, false, false]; }
  else if (o.kind === "footpath_legacy" || o.kind === "park_entrance") at = o.end;
  else if (o.kind === "ride") {
    // After the name come two more texts, the colors, and where guests sit in each of the 4 kinds of cars.
    at = datName(b, datName(b, o.end).end).end;
    const colors = b[at++]; at += (colors === 255 ? 32 : colors) * 3;
    for (let i = 0; i < 4; i++) { let n = b[at++]; if (n === 255) { n = v.getUint16(at, true); at += 2; } at += n; }
  }
  const all = sheet(b, at), { base, more } = LOOKS[o.kind] ?? {};
  // A ride has three pictures, one for each kind of track it can have. The first kind can be empty.
  const first = o.kind === "ride" ? Math.max(0, [b[12], b[13], b[14]].findIndex((x) => x !== 255)) : base;
  return { on, extra: more ?? extra, base: first, moves, get: async (i) => all.get(i, on) };
}

/** The same for a .parkobj. Its pictures are PNG files, or one file in the game's own format. */
function jsonPictures(o, root, path) {
  const p = o.json.properties ?? {}, wall = o.kind === "scenery_wall", banner = o.kind === "footpath_banner";
  const on = [!!p.hasPrimaryColour || banner, !!p.hasSecondaryColour, !!p.hasTertiaryColour], extra = [], files = new Map();
  if (p.hasGlass) extra.push([wall ? 6 : 4, true]);
  if (p.hasOverlayImage) extra.push([4, false]);
  if ((wall && p.isDoor && !p.hasGlass) || banner) extra.push([1, false]);
  const file = (name, use) => { if (!files.has(name)) files.set(name, call("fs.readInside", { root, path, name, bytes: true }).then((t) => use(toBytes(t)))); return files.get(name); };
  // One text can stand for many pictures: "$LGX:images.dat[0..15]".
  const list = (o.json.images ?? []).flatMap((x) => {
    const t = typeof x === "string" ? x : x?.gx;
    if (typeof t !== "string") return [x];
    const r = t.match(/^(.*)\[(\d+)(?:\.\.(\d+))?\]$/);
    if (!r) return [t.startsWith("$LGX:") ? { sheet: t.slice(5), whole: true } : { path: t }];
    const a = Number(r[2]), z = Number(r[3] ?? r[2]), many = Math.min(Math.abs(z - a) + 1, 5000);
    return Array.from({ length: many }, (_, i) => (r[1].startsWith("$LGX:") ? { sheet: r[1].slice(5), at: a + (z < a ? -i : i), x: x.x, y: x.y } : null));
  });
  const { base, more } = LOOKS[o.kind] ?? {};
  if (o.kind === "scenery_group") on[0] = true;
  return { on, extra: more ?? extra, base, moves: !!p.isAnimated, get: async (i) => {
    const whole = list[0]?.whole ? { ...list[0], at: i } : null, x = whole ?? list[i];
    if (!x) return null;
    if (x.sheet) { const got = (await file(x.sheet, (b) => sheet(b, 0))).get(x.at, on); return got && { ...got, x: x.x ?? got.x, y: x.y ?? got.y }; }
    if (!x.path) return null;
    const from = await file(x.path, (b) => createImageBitmap(new Blob([b])));
    const w = x.srcWidth || from.width, h = x.srcHeight || from.height, c = document.createElement("canvas");
    if (w > 1024 || h > 1024) return null;
    c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(from, -(x.srcX ?? 0), -(x.srcY ?? 0));
    const px = g.getImageData(0, 0, w, h).data;
    for (let j = 0; j < px.length; j += 4) if (px[j + 3]) [px[j], px[j + 1], px[j + 2]] = ramp[shown(numberOf(px[j], px[j + 1], px[j + 2]), on)];
    return { w, h, x: x.x ?? 0, y: x.y ?? 0, px };
  } };
}

/** Puts the parts of side `side` on top of each other, like the game does. */
async function sideOf(from, side) {
  const parts = [];
  for (const [add, glass, right = 0, down = 0] of [[0, false], ...from.extra]) { const x = await from.get((from.base ?? 0) + side + add); if (x && x.px.some((c, i) => i % 4 === 3 && c)) parts.push({ ...x, x: x.x + right, y: x.y + down, glass }); }
  if (!parts.length) return null;
  const left = Math.min(...parts.map((p) => p.x)), top = Math.min(...parts.map((p) => p.y)), w = Math.max(...parts.map((p) => p.x + p.w)) - left, h = Math.max(...parts.map((p) => p.y + p.h)) - top;
  if (w > 2048 || h > 2048) return null;
  const c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = w; c.height = h;
  for (const p of parts) {
    const one = document.createElement("canvas");
    one.width = p.w; one.height = p.h;
    one.getContext("2d").putImageData(new ImageData(p.px, p.w, p.h), 0, 0);
    g.globalAlpha = p.glass ? 0.35 : 1;
    g.drawImage(one, p.x - left, p.y - top);
  }
  return c;
}

/** A palette has no picture, so we show its colors. */
async function swatches(root, path) {
  const list = fill((await readPalette(root, path)).general.colours, 236), c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = 20; c.height = 12;
  list.forEach((x, i) => { g.fillStyle = x; g.fillRect(Math.floor(i / 12), i % 12, 1, 1); });
  return c;
}

/** Makes it fit in the middle of a picture of this size, as large as possible, with sharp pixels. */
function framed(c, width, height) {
  const fit = Math.min(width / c.width, height / c.height), k = fit >= 1 ? Math.floor(fit) : fit, out = document.createElement("canvas"), g = out.getContext("2d");
  out.width = width; out.height = height;
  g.imageSmoothingEnabled = k < 1;
  g.drawImage(c, Math.round((width - c.width * k) / 2), Math.round((height - c.height * k) / 2), Math.round(c.width * k), Math.round(c.height * k));
  return { data: out.toDataURL("image/png").split(",")[1] };
}

const pictures = (o, root, path) => (o.json ? (mk.inside ? jsonPictures(o, root, path) : null) : datPictures(o));
/** The small picture for a list. null = it has none, or we can't read it. The name still shows then. */
async function thumb(o, root, path) {
  try { await colorsReady(); const from = o.kind === "water" ? null : pictures(o, root, path), c = o.kind === "water" ? await swatches(root, path) : from && await sideOf(from, 0); return c ? framed(c, 160, 112) : null; } catch { return null; }
}

/** What shows under the chevron: every side, and what the file says about itself. */
async function aboutObject(o) {
  const full = await readObject("objects", o.path), out = [], seen = new Set();
  let from = null, trouble = "";
  try {
    if (!ramp) asking = null;
    await colorsReady(); from = o.kind === "water" ? null : pictures(full, "objects", o.path);
    if (o.kind === "water") { const image = framed(await swatches("objects", o.path), 640, 360); out.push({ id: "0", title: o.title, image, full: image }); }
    for (let side = 0; from && side < (/^scenery_(small|large)$/.test(o.kind) ? 4 : 1); side++) {
      const c = await sideOf(from, side);
      if (!c) continue;
      const image = framed(c, 640, 360);
      if (!seen.has(image.data)) { seen.add(image.data); out.push({ id: String(side), title: `Side ${side + 1}`, image, full: image }); }
    }
  } catch (e) { trouble = e.message; }
  if (out.length === 1) out[0].title = o.title;
  const n = from?.on.filter(Boolean).length ?? 0, by = full.json?.authors;
  return { images: out, text: [
    [OBJECTS[o.kind], n && `you can choose ${n === 1 ? "1 color" : `${n} colors`}`, from?.moves && "it moves"].filter(Boolean).join(", "),
    by?.length && `Made by ${[by].flat().join(", ")}`, `File: ${o.path}`, `Name inside the game: ${full.json ? full.id : full.id.split("|")[1].trim()}`,
    !out.length && (trouble ? `⚠ ${trouble}` : full.json && !mk.inside ? "Update OpenClient to see the pictures of this kind of file." : "This file has no picture of its own that OpenClient can show."),
  ].filter(Boolean).join("\n") };
}

/** Any picture becomes a small PNG that fits. The game only knows see-through or not, nothing in between. */
async function shrink(bytes, width, height, edge = 0) {
  const from = await createImageBitmap(new Blob([bytes])).catch(() => { throw new Error("That isn't a picture that OpenClient can read."); });
  const c = document.createElement("canvas"), k = Math.min((width - 2 * edge) / from.width, (height - 2 * edge) / from.height), w = Math.max(1, from.width * k), h = Math.max(1, from.height * k);
  c.width = width; c.height = height;
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(from, (width - w) / 2, (height - h) / 2, w, h);
  const p = g.getImageData(0, 0, width, height);
  for (let i = 3; i < p.data.length; i += 4) p.data[i] = p.data[i] < 128 ? 0 : 255;
  g.putImageData(p, 0, 0);
  return c.toDataURL("image/png").split(",")[1];
}
/** A small tree, for a scenery group without a picture. */
function tree() {
  const c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = 31; c.height = 27;
  const box = (color, x, y, w, h) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  box("#6f4b17", 14, 18, 4, 6); box("#2f6b1f", 8, 8, 16, 10); box("#2f6b1f", 11, 4, 10, 4); box("#4f8f2f", 10, 8, 8, 6); box("#4f8f2f", 13, 5, 5, 3);
  return c.toDataURL("image/png").split(",")[1];
}

/** Lets you pick a file, uses it, and throws our copy away again. */
async function picked(types, use) {
  const got = await call("fs.import", { root: "workshop", path: "picked", types, temporary: true });
  if (!got) return;
  try { return await use(got[0]); } finally { await call("fs.remove", { root: "workshop", paths: got }).catch(() => {}); }
}

async function loadMaker() {
  const saved = JSON.parse(await call("fs.readText", { root: "workshop", path: "maker.json" }).catch(() => "{}"));
  mk.by ||= saved.by ?? "";
  await loadOwn();
}

async function loadOwn() {
  const list = (await call("fs.list", { root: "objects", path: OWN }).catch(() => null)) ?? [];
  mk.own = [];
  for (const f of list) if (type(f.name) === "parkobj") { const o = await readObject("objects", `${OWN}/${f.name}`).catch(() => null); mk.own.push({ file: f.name, title: o?.title ?? f.name, kind: o?.kind ?? "" }); }
}

/** Every folder with scenery in it. */
async function findFolders(path = "", deep = 0) {
  const list = (await call("fs.list", { root: "objects", path }).catch(() => null)) ?? [], out = [];
  const n = list.filter((f) => !f.dir && ["dat", "pob", "parkobj"].includes(type(f.name))).length;
  if (n && path !== OWN) out.push({ id: path || ".", title: `${path.replace(/^RCTSpace\//, "RCTSpace: ") || "Your object folder"} (${n})` });
  if (deep < 3) for (const f of list) if (f.dir) out.push(...(await findFolders(path ? `${path}/${f.name}` : f.name, deep + 1)));
  return out;
}

async function loadFolder() {
  const path = mk.folder === "." ? "" : mk.folder, all = (await call("fs.list", { root: "objects", path })).filter((f) => !f.dir && ["dat", "pob", "parkobj"].includes(type(f.name)));
  const found = [];
  asking = null; // it can have gone wrong before, or the palette can be a new one with the same name
  if (!(await colorsReady().then(() => true, () => false))) s.note = "Couldn't get the game's colors from GitHub, so you only see names for now.";
  // A few at a time: that's much faster than one by one, and doesn't ask for hundreds at once.
  for (let i = 0; i < all.length; i += 12) {
    mk.step = { label: `Reading scenery: ${i} of ${all.length}`, value: i / all.length }; draw();
    found.push(...(await Promise.all(all.slice(i, i + 12).map(async (f) => {
      const at = path ? `${path}/${f.name}` : f.name, o = await readObject("objects", at).catch(() => null);
      if (o?.kind === "water") mk.found[at] = o.title;
      return o && SCENERY[o.kind] ? { id: o.id, kind: o.kind, title: o.title, path: at, image: await thumb(o, "objects", at) } : null;
    }))));
  }
  mk.inFolder = found.filter(Boolean).sort((a, b) => a.title.localeCompare(b.title));
  if (!mk.inFolder.length) s.note = "There is no scenery in this folder that can go in a group.";
}

/** Draws everything in the lists again, in the palette that you chose. */
async function repaint() {
  asking = null;
  for (const k of Object.keys(s.open)) if (k.startsWith("m:pick|")) delete s.open[k];
  await colorsReady();
  const all = [...new Set([...mk.inFolder, ...mk.entries])].filter((o) => o.path);
  for (let i = 0; i < all.length; i += 12) {
    mk.step = { label: `Drawing scenery: ${i} of ${all.length}`, value: i / all.length }; draw();
    await Promise.all(all.slice(i, i + 12).map(async (o) => { const full = await readObject("objects", o.path).catch(() => null); if (full) o.image = await thumb(full, "objects", o.path); }));
  }
}
/** The palettes to choose from: the usual one, your own, and the ones in folders that you looked in. */
const paints = () => [{ id: "", title: "The game's own colors" }, ...mk.own.filter((o) => o.kind === "water").map((o) => ({ id: `${OWN}/${o.file}`, title: o.title })), ...Object.entries(mk.found).map(([id, title]) => ({ id, title }))];

// ---- palettes

const fill = (list, n) => Array.from({ length: n }, (_, i) => (/^#[0-9a-f]{6}$/i.test(list?.[i] ?? "") ? list[i].toLowerCase() : "#000000"));
/** From the "palettes" of an object to our lists of colors. What it doesn't have stays as it was. */
function useColors(palettes) {
  if (!palettes?.general?.colours) throw new Error("There is no palette in this file.");
  const now = mk.colors ?? {};
  mk.colors = Object.fromEntries(Object.keys(PALETTES).map((k) => [k, palettes[k]?.colours ? fill(palettes[k].colours, k === "general" ? 236 : 15) : now[k] ?? fill([], k === "general" ? 236 : 15)]));
}
async function defaultColors() { useColors(JSON.parse(await call("net.fetch", { url: DEFAULT_WATER })).properties.palettes); }

const hex = (r, g, b) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
async function openPalette(path) {
  if (type(path) === "bmp") {
    const b = await readBytes("workshop", path), v = new DataView(b.buffer), at = 14 + v.getUint32(14, true);
    if (b[0] !== 0x42 || b[1] !== 0x4d || v.getUint16(28, true) !== 8 || b.length < at + 1024) throw new Error("This .bmp has no palette with 256 colors.");
    if (!mk.colors) await defaultColors(); // a .bmp doesn't have the colors of the moving water
    return useColors({ general: { colours: Array.from({ length: 236 }, (_, i) => { const p = at + (i + 10) * 4; return hex(b[p + 2], b[p + 1], b[p]); }) } });
  }
  useColors(await readPalette("workshop", path));
}

/** The palettes in a water object, old or new. */
async function readPalette(root, path) {
  const o = await readObject(root, path);
  if (o?.kind !== "water") throw new Error("There is no palette in this file.");
  if (o.json) return o.json.properties?.palettes;
  // The original game keeps the colors as "pictures": first a list of them, then blue, green and red for each color.
  const b = o.inside, v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = v.getUint32(o.end, true), list = o.end + 8, data = list + n * 16, out = {};
  Object.keys(PALETTES).forEach((k, i) => {
    if (i >= n) return;
    const from = data + v.getUint32(list + i * 16, true), many = v.getInt16(list + i * 16 + 4, true);
    out[k] = { colours: Array.from({ length: Math.max(0, many) }, (_, j) => hex(b[from + j * 3 + 2], b[from + j * 3 + 1], b[from + j * 3])) };
  });
  return out;
}

/** The general colors in rows of 12, and the moving water in rows of its own. */
function rows() {
  const out = [];
  for (let i = 0; i < 236; i += 12) out.push({ id: `general:${i}`, key: "general", from: i, label: `${i + 10} to ${Math.min(i + 21, 245)}`, colors: mk.colors.general.slice(i, i + 12) });
  for (const k of Object.keys(PALETTES).slice(1)) out.push({ id: `${k}:0`, key: k, from: 0, label: `${k.startsWith("waves") ? "Waves" : "Sparkles"} ${Number(k.at(-1)) + 1}`, colors: mk.colors[k] });
  return out;
}

/** Turns the color (in degrees) and makes it lighter or darker. */
function shift(color, turn, light) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const h = ((!d ? 0 : max === r ? (g - b) / d + 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + turn + 360) % 360, l0 = (max + min) / 2, sat = d ? d / (1 - Math.abs(2 * l0 - 1)) : 0;
  const l = Math.min(1, Math.max(0, l0 + light)), a = sat * Math.min(l, 1 - l), f = (n) => { const k = (n + h / 30) % 12; return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** The checksum that every part of a PNG ends with. */
function crc(b) { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; }

/** A screenshot of OpenRCT2 has a list of its 256 colors in it. Replace that list, and you see your palette in a real park. */
function preview() {
  if (!mk.shotBytes || !mk.colors) return null;
  const b = mk.shotBytes.slice(), v = new DataView(b.buffer);
  if (v.getUint32(0) !== 0x89504e47 || b[24] !== 8 || b[25] !== 3) return null;
  for (let at = 8; at + 12 <= b.length; at += 12 + v.getUint32(at)) {
    if (v.getUint32(at + 4) !== 0x504c5445) continue; // "PLTE"
    const n = v.getUint32(at);
    mk.colors.general.forEach((c, i) => { const p = (i + 10) * 3; if (p + 3 <= n) [1, 3, 5].forEach((j, k) => { b[at + 8 + p + k] = parseInt(c.slice(j, j + 2), 16); }); });
    v.setUint32(at + 8 + n, crc(b.subarray(at + 4, at + 8 + n)));
    return toBase64(b);
  }
  return null;
}

async function loadShots() {
  const list = (await call("fs.list", { root: "screenshots", path: "" }).catch(() => null)) ?? [];
  mk.shots = list.filter((f) => !f.dir && type(f.name) === "png" && f.size < 5 << 20).sort((a, b) => b.time - a.time).slice(0, 100).map((f) => f.name);
  if (!mk.shots.includes(mk.shot)) { mk.shot = mk.shots[0] ?? ""; mk.shotBytes = null; }
  if (mk.shot && !mk.shotBytes) mk.shotBytes = await readBytes("screenshots", mk.shot);
}

// ---- putting it together

async function create() {
  const kind = KINDS[mk.what], by = mk.by.split(",").map((x) => x.trim()).filter(Boolean), user = slug(by[0] ?? ""), code = slug(mk.name);
  if (!user) throw new Error("Fill in your name first, with at least one letter from a to z or a number.");
  if (!code) throw new Error("Give it a name first, with at least one letter from a to z or a number.");
  if (mk.what === "music" && !mk.tracks.length) throw new Error("Add at least one song.");
  if (mk.what === "group" && !mk.entries.length) throw new Error("Add some scenery to the group first.");
  if (mk.what === "palette" && !mk.colors) throw new Error("Choose the colors to start with first.");
  const id = `${user}.${kind.id}.${code}`, files = [];
  const o = { id, authors: by, version: "1.0", sourceGame: "custom", objectType: kind.id, properties: {}, strings: { name: { "en-GB": mk.name.trim(), ...Object.fromEntries(Object.entries(mk.names).filter(([, t]) => t.trim())) } } };
  if (mk.what === "music") {
    o.properties.tracks = mk.tracks.map((t, i) => ({ source: `music/${i + 1}.ogg`, name: t.title, composer: t.composer }));
    // A merry-go-round only takes music that names it, and guests then like it more.
    if (mk.merry) Object.assign(o.properties, { rideTypes: ["merry_go_round"], niceFactor: 1 });
    mk.tracks.forEach((t, i) => files.push({ name: `music/${i + 1}.ogg`, root: "workshop", path: t.path }));
    if (mk.picture) { o.images = [{ path: "images/preview.png", x: 0, y: 0 }]; files.push({ name: "images/preview.png", data: mk.picture }); }
  } else if (mk.what === "group") {
    o.properties = { entries: mk.entries.map((e) => e.id), priority: 40 };
    // The same picture twice: one for the tab, and one for when you choose objects.
    o.images = [0, 1].map(() => ({ path: "images/tab.png", x: 0, y: 0 }));
    files.push({ name: "images/tab.png", data: mk.picture ?? tree() });
  } else {
    o.properties = { allowDucks: mk.ducks, palettes: Object.fromEntries(Object.entries(PALETTES).map(([k, index]) => [k, { index, colours: mk.colors[k].map((c) => c.toUpperCase()) }])) };
  }
  await call("fs.pack", { root: "objects", path: `${OWN}/${id}.parkobj`, files: [{ name: "object.json", text: JSON.stringify(o, null, 2) }, ...files] });
  await call("fs.writeText", { root: "workshop", path: "maker.json", text: JSON.stringify({ by: mk.by }) });
  await dropTracks(mk.tracks);
  const where = { music: "in the music list of a ride", group: "as a tab in the scenery window", palette: "as the water of a park" }[mk.what];
  s.note = `${mk.name.trim()} is ready. Start OpenRCT2 again, turn it on under Object Selection, and you find it ${where}. The same name again replaces it.`;
  Object.assign(mk, fresh());
  await loadOwn();
}
const dropTracks = (list) => (list.length ? call("fs.remove", { root: "workshop", paths: list.map((t) => t.path) }).catch(() => {}) : null);

function makeTab(status) {
  const blocks = [{ type: "select", id: "m:what", label: "What do you want to make?", value: mk.what, options: Object.entries(KINDS).map(([id, k]) => ({ id, title: k.title })) }];
  const btn = (id, label, main) => ({ type: "button", id: `m:${id}`, label, main }), say = (t) => ({ type: "text", text: t }), head = (t) => ({ type: "heading", text: t });
  if (!mk.can) return [say("To make your own objects you first need the newest version of OpenClient.")];
  blocks.push(...status, ...(mk.step ? [{ type: "progress", ...mk.step }] : []));
  blocks.push({ type: "input", id: "m:by", label: "Your name (more names? put commas between them)", value: mk.by }, { type: "input", id: "m:name", label: `Name of the ${KINDS[mk.what].title.toLowerCase()}, in English`, value: mk.name });
  const image = (about) => [
    ...(mk.picture ? [{ type: "images", id: "m:picture", items: [{ id: "p", title: "Your picture", image: { data: mk.picture }, full: { data: mk.picture } }] }] : []),
    btn("image", mk.picture ? "Another picture" : "Choose a picture"), ...(mk.picture ? [btn("noimage", "Without a picture")] : []), say(about),
  ];
  if (mk.what === "music") {
    blocks.push(head("Songs"), say("MP3, FLAC, WAV, M4A and more. OpenClient converts them for the game. Only use music that you're allowed to use, above all if you share it."));
    mk.tracks.forEach((t, i) => blocks.push({ type: "input", id: `m:title:${i}`, label: `Song ${i + 1}`, value: t.title }, { type: "input", id: `m:composer:${i}`, label: `Composer of song ${i + 1}`, value: t.composer }, btn(`drop:${i}`, `Remove song ${i + 1}`)));
    if (mk.tracks.length < 30) blocks.push(btn("songs", mk.tracks.length ? "Add more songs" : "Choose songs"));
    blocks.push({ type: "toggle", id: "m:merry", label: "For the merry-go-round (then only that ride can play it)", value: mk.merry }, head("Picture"), ...image("Not needed. OpenClient makes it 112 by 112 pixels."));
  }
  if (mk.what === "group") {
    blocks.push(head("Scenery"), ...(mk.folders.length
      ? [{ type: "select", id: "m:folder", label: "Look in", value: mk.folder, options: mk.folders }]
      : [btn("folders", "Look for scenery"), say("It looks in OpenRCT2's object folder, also at what you installed from RCTSpace.")]), btn("file", "Add an object file"));
    if (mk.inFolder.length || mk.entries.length) { const all = paints(); blocks.push({ type: "select", id: "m:paint", label: "Show in palette", value: all.some((x) => x.id === mk.paint) ? mk.paint : "", options: all }, ...(all.length > 1 ? [] : [say("Palettes that you make yourself also show up in this menu.")])); }
    if (mk.inFolder.length) {
      const words = mk.find.toLowerCase(), shown = mk.inFolder.filter((o) => o.title.toLowerCase().includes(words)), chosen = new Set(mk.entries.map((e) => e.id));
      blocks.push({ type: "input", id: "m:find", label: "Search", value: mk.find }, btn("all", `Add all ${shown.length}`),
        longList("m:pick", `${mk.folder}|${mk.find}`, shown, (o) => ({ id: o.id, title: o.title, subtitle: SCENERY[o.kind], image: o.image, on: chosen.has(o.id), onLabel: "In the group", open: !!s.open[`m:pick|${o.id}`], details: s.open[`m:pick|${o.id}`] })));
    }
    if (mk.entries.length) blocks.push(head(`In the group: ${mk.entries.length}`), btn("none", "Take everything out"), longList("m:entry", "", mk.entries, (o) => ({ id: o.id, title: o.title, subtitle: SCENERY[o.kind], image: o.image, more: [{ id: "up", label: "Up" }, { id: "down", label: "Down" }, { id: "out", label: "Remove" }] })));
    blocks.push(head("Picture on the tab"), ...image("Without one you get a small tree. OpenClient makes it the right size."));
  }
  if (mk.what === "palette") {
    blocks.push(say("A palette changes all colors of a park, like the grass, the water and the rides."), btn("default", mk.colors ? "Back to the game's colors" : "Start with the game's colors"), btn("open", "Open a palette"));
    if (mk.colors) {
      const seen = preview(), all = rows();
      blocks.push(...(mk.shots.length ? [{ type: "select", id: "m:shot", label: "Screenshot for the example", value: mk.shot, options: mk.shots.map((f) => ({ id: f, title: f })) }] : []),
        ...(seen ? [{ type: "images", id: "m:preview", items: [{ id: "p", title: "Your palette. Choose it to see it large", image: { data: seen }, full: { data: seen } }] }]
          : [say(mk.shots.length ? "This screenshot can't show the palette. Choose one that OpenRCT2 made." : "Do you want to see your palette in a park? Make a screenshot in OpenRCT2 first, then come back.")]),
        { type: "select", id: "m:row", label: "Change a whole row", value: mk.row, options: [{ id: "all", title: "All colors" }, ...all.map((r) => ({ id: r.id, title: r.label }))] },
        btn("turn:-15", "Hue −"), btn("turn:15", "Hue +"), btn("light:-0.04", "Darker"), btn("light:0.04", "Lighter"),
        head("Colors"), ...all.slice(0, 20).map((r) => ({ type: "colors", id: `m:color:${r.id}`, label: r.label, items: r.colors })),
        head("Moving water"), ...all.slice(20).map((r) => ({ type: "colors", id: `m:color:${r.id}`, label: r.label, items: r.colors })),
        { type: "toggle", id: "m:ducks", label: "Ducks on the water", value: mk.ducks });
    }
  }
  blocks.push(head("Name in another language"), { type: "select", id: "m:lang", label: "Language", value: mk.lang, options: LANGUAGES.map((l) => ({ ...l, title: mk.names[l.id] ? `${l.title}: ${mk.names[l.id]}` : l.title })) },
    { type: "input", id: "m:translate", label: "Name (not needed)", value: mk.names[mk.lang] ?? "" }, btn("create", "Make it", true));
  if (mk.own.length) blocks.push(head("Made by you"), { type: "list", id: "m:own", items: mk.own.map((o) => ({ id: o.file, title: o.title, subtitle: Object.values(KINDS).find((k) => k.id === o.kind)?.title ?? "", more: [{ id: "delete", label: "Delete" }] })) });
  return blocks;
}

/** Something was used on the tab "Make your own". `rest` is what comes after the first word, like "turn:15". */
async function make(what, rest, { item, value, action }) {
  const set = (k) => { mk[k] = value; draw(); };
  if (["by", "name", "merry", "ducks", "row", "lang", "find"].includes(what)) return set(what);
  if (what === "what") { s.note = ""; s.error = ""; const old = mk.tracks; Object.assign(mk, fresh(), { what: value, name: mk.name }); draw(); return dropTracks(old); }
  if (what === "translate") { mk.names[mk.lang] = value; return draw(); }
  if (what === "title" || what === "composer") { mk.tracks[Number(rest[0])][what] = value; return draw(); }
  if (what === "drop") { const [t] = mk.tracks.splice(Number(rest[0]), 1); draw(); return dropTracks([t]); }
  if (what === "songs") return work("Choose your music. After that it gets converted, and the bar at the top shows how far it is.", async () => {
    const got = await call("audio.import", { root: "workshop", path: "music" });
    if (got) mk.tracks = [...mk.tracks, ...got.map((x) => ({ path: x.path, title: x.title, composer: "" }))].slice(0, 30);
  });
  if (what === "image") return work("Choose a picture...", () => picked(["png", "jpg", "jpeg", "webp", "gif", "bmp"], async (p) => { const b = await readBytes("workshop", p); mk.picture = mk.what === "music" ? await shrink(b, 112, 112) : await shrink(b, 31, 27, 1); }));
  if (what === "noimage") { mk.picture = null; return draw(); }
  if (what === "folders") return work("Looking for scenery...", async () => { mk.folders = await findFolders(); if (!mk.folders.length) s.note = "There is no extra scenery yet. Install some on the RCTSpace tab, or add an object file."; });
  if (what === "paint") { mk.paint = value; return work("Drawing the scenery again...", () => repaint().finally(() => { mk.step = null; })); }
  if (what === "folder") { mk.folder = value; mk.find = ""; mk.inFolder = []; return work("Reading the scenery...", () => loadFolder().finally(() => { mk.step = null; })); }
  const add = (list) => { const have = new Set(mk.entries.map((e) => e.id)); mk.entries.push(...list.filter((o) => !have.has(o.id))); };
  if (what === "file") return work("Choose an object...", () => picked(["dat", "pob", "parkobj", "json"], async (p) => { const o = await readObject("workshop", p); if (!SCENERY[o?.kind]) throw new Error("That object can't go in a scenery group. Small and large scenery, walls, banners and path items can."); add([{ id: o.id, kind: o.kind, title: o.title, image: await thumb(o, "workshop", p) }]); s.note = `Added ${o.title}. The game also needs that file itself in its object folder.`; }));
  if (what === "all") { add(mk.inFolder.filter((o) => o.title.toLowerCase().includes(mk.find.toLowerCase()))); return draw(); }
  if (what === "none") { mk.entries = []; return draw(); }
  if (what === "pick") { if (value) add(mk.inFolder.filter((o) => o.id === item)); else mk.entries = mk.entries.filter((e) => e.id !== item); return draw(); }
  if (what === "entry") {
    const i = mk.entries.findIndex((e) => e.id === item), [e] = mk.entries.splice(i, 1);
    if (action !== "out") mk.entries.splice(Math.max(0, action === "up" ? i - 1 : i + 1), 0, e);
    return draw();
  }
  if (what === "default") return work("Getting the colors...", async () => { await defaultColors(); await loadShots(); });
  if (what === "open") return work("Choose a palette (.parkobj, .json, .dat or .bmp)...", async () => { await picked(["parkobj", "json", "dat", "bmp"], openPalette); if (mk.colors) await loadShots(); });
  if (what === "shot") { mk.shot = value; mk.shotBytes = null; return work("", loadShots); }
  if (what === "color") { mk.colors[rest[0]][Number(rest[1]) + Number(item)] = value; return draw(); }
  if (what === "turn" || what === "light") {
    const by = Number(rest[0]);
    for (const r of rows()) if (mk.row === "all" || mk.row === r.id) r.colors.forEach((c, i) => { mk.colors[r.key][r.from + i] = what === "turn" ? shift(c, by, 0) : shift(c, 0, by); });
    return draw();
  }
  if (what === "create") return work("Making it...", create);
  if (what === "own") return work("", async () => { if (await call("fs.delete", { root: "objects", paths: [`${OWN}/${item}`] })) { if (mk.paint === `${OWN}/${item}`) { mk.paint = ""; await repaint().finally(() => { mk.step = null; }); } await loadOwn(); } });
}

// ------------------------------------------------------------------ your files
//
// A browser for everything that you have in OpenRCT2's folders, as one long list. OpenClient tells us which lines are
// close to your screen: what you see, and one full screen above and below. We only have pictures for those. When you
// scroll on, the ones that are too far away go out of memory again, so it doesn't matter how many files you have.

/** Every subtab: its folder, the file types in it, and how to read one. The ones with `rare` only show when you have some. */
const SHELVES = {
  objects: { title: "Objects", root: "objects", types: ["dat", "pob", "parkobj", "json"] },
  saves: { title: "Saves", root: "parks", types: ["park", "sv6", "sv4", "sv7"], read: readPark, play: true },
  scenarios: { title: "Scenarios", root: "scenarios", types: ["park", "sc6", "sc4", "sea"], read: readPark, play: true },
  tracks: { title: "Tracks", root: "tracks", types: ["td6", "td4", "td7"], read: readTrack },
  plugins: { title: "Plugins", root: "plugins", types: ["js"], read: readPlugin },
  screenshots: { title: "Screenshots", root: "screenshots", types: ["png"], read: readShot },
  landscapes: { title: "Landscapes", root: "landscapes", types: ["park", "sc6", "sc4"], read: readPark, rare: true },
  heightmaps: { title: "Heightmaps", root: "heightmaps", types: ["png", "bmp"], read: async (f) => (type(f.path) === "png" ? readShot(f) : {}), rare: true },
  themes: { title: "Themes", root: "themes", types: ["json"], read: async (f) => { const o = JSON.parse(await call("fs.readText", { root: f.root, path: f.path })); return { title: typeof o.name === "string" ? o.name : "" }; }, rare: true },
  sequences: { title: "Title sequences", root: "sequences", types: ["parkseq"], read: readSequence, rare: true },
  packs: { title: "Asset packs", root: "assetpacks", types: ["parkap"], read: readPack, rare: true },
  replays: { title: "Replays", root: "replays", types: ["parkrep", "sv6r"], read: async () => ({}), rare: true },
};
/** Kinds of objects, in the words that we show. */
const OBJECTS = { ride: "Ride or shop", ...SCENERY, scenery_group: "Scenery group", footpath_legacy: "Path", footpath_surface: "Path surface", footpath_railings: "Path railings", park_entrance: "Park entrance", station: "Station", water: "Palette", music: "Ride music",
  terrain_surface: "Ground", terrain_edge: "Cliff edge", audio: "Sounds", scenario_meta: "Scenario info", peep_names: "Guest names", peep_animations: "Guest looks", climate: "Climate" };
/** The rides by number, like a track file stores them. */
const RIDES = "Spiral Roller Coaster|Stand-up Roller Coaster|Suspended Swinging Coaster|Inverted Roller Coaster|Junior Roller Coaster|Miniature Railway|Monorail|Mini Suspended Coaster|Boat Hire|Wooden Wild Mouse|Steeplechase|Car Ride|Launched Freefall|Bobsleigh Coaster|Observation Tower|Looping Roller Coaster|Dinghy Slide|Mine Train Coaster|Chairlift|Corkscrew Roller Coaster|Maze|Spiral Slide|Go-Karts|Log Flume|River Rapids|Dodgems|Swinging Ship|Swinging Inverter Ship|Food Stall||Drink Stall||Shop|Merry-Go-Round||Information Kiosk|Toilets|Ferris Wheel|Motion Simulator|3D Cinema|Top Spin|Space Rings|Reverse Freefall Coaster|Lift|Vertical Drop Roller Coaster|Cash Machine|Twist|Haunted House|First Aid Room|Circus|Ghost Train|Twister Roller Coaster|Wooden Roller Coaster|Side-Friction Roller Coaster|Steel Wild Mouse|Multi-Dimension Roller Coaster||Flying Roller Coaster||Virginia Reel|Splash Boats|Mini Helicopters|Lay-down Roller Coaster|Suspended Monorail||Reverser Roller Coaster|Heartline Twister Coaster|Mini Golf|Giga Coaster|Roto-Drop|Flying Saucers|Crooked House|Monorail Cycles|Compact Inverted Coaster|Water Coaster|Air Powered Vertical Coaster|Inverted Hairpin Coaster|Magic Carpet|Submarine Ride|River Rafts||Enterprise|||||Inverted Impulse Coaster|Mini Roller Coaster|Mine Ride||LIM Launched Roller Coaster|Hybrid Coaster|Single Rail Roller Coaster|Alpine Coaster|Classic Wooden Roller Coaster|Classic Stand-up Roller Coaster".split("|");
const MONTHS = ["March", "April", "May", "June", "July", "August", "September", "October"]; // a park is closed in winter

s.browser = { can: false, shelf: "objects", list: null, shown: [], folder: "", kind: "", find: "", have: [], step: null, music: null };
const fb = s.browser;
/** What we know about a file (small, stays), and its pictures (large, only for lines close to your screen). */
const known = new Map(), pics = new Map();
/** Which lines of every long list are close to your screen. */
const nearby = {};
const nearOf = (id) => nearby[id] ?? { from: 0, to: 24 };
/** One list block. Older versions of OpenClient get the first 500 lines. */
const longList = (id, what, all, line) => {
  if (!fb.can) return { type: "list", id, items: all.slice(0, 500).map(line) };
  const { from, to } = nearOf(id), a = Math.min(from, Math.max(0, all.length - 1));
  return { type: "list", id, total: all.length, from: a, what, items: all.slice(a, Math.min(to, a + 500)).map(line) };
};
/** Changes when the file does, so we then read it again. */
const mark = (f) => `${f.root}|${f.path}|${f.time}|${f.size}`;
const sizeOf = (n) => (n < 1 << 20 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const when = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const folderOf = (f) => f.path.split("/").slice(0, -1).join("/");
const nameOf = (f) => f.path.split("/").pop().replace(/\.[^.]+$/, "");

async function walk(root, types, path = "", deep = 0) {
  const list = (await call("fs.list", { root, path }).catch(() => null)) ?? [], out = [];
  for (const f of list) {
    const at = path ? `${path}/${f.name}` : f.name;
    if (f.dir) { if (deep < 5) out.push(...(await walk(root, types, at, deep + 1))); }
    else if (types.includes(type(f.name))) out.push({ root, path: at, size: f.size, time: f.time });
  }
  return out;
}

/** A text that ends with a zero, and whole numbers of 4 bytes. That's how a .park stores nearly everything. */
function reader(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  return {
    text() { const from = at; while (at < b.length && b[at]) at++; return new TextDecoder().decode(b.subarray(from, at++)); },
    int() { at += 4; return v.getInt32(at - 4, true); }, skip(n) { at += n; }, get at() { return at; }, set at(n) { at = n; },
  };
}

/** A .park starts with 64 bytes about the file, then a list of its parts. Everything after that is packed as one piece. */
async function readPark(f) {
  if (["sc6", "sea"].includes(type(f.path))) return readOldScenario(f);
  if (type(f.path) !== "park") return {};
  const part = async (offset, length) => toBytes(await call("fs.readBytes", { root: f.root, path: f.path, offset, length }));
  const top = await part(0, 64 + 20 * 100), v = new DataView(top.buffer);
  if (top.length < 64 || v.getUint32(0, true) !== 0x4b524150) throw new Error("This isn't a park of OpenRCT2."); // "PARK"
  const many = v.getUint32(12, true), how = v.getUint32(24, true), start = 64 + many * 20;
  for (let i = 0; i < many && i < 100; i++) {
    const at = 64 + i * 20;
    if (v.getUint32(at, true) !== 0x39) continue; // the part with the preview
    const from = Number(v.getBigUint64(at + 4, true)), length = Number(v.getBigUint64(at + 12, true));
    if (length > 5 << 20) break;
    return previewOf(f, how === 0 ? await part(start + from, length) : toBytes(await call("fs.readPacked", { root: f.root, path: f.path, how: how === 1 ? "gzip" : "zstd", from: start, at: from, length })));
  }
  return { about: "Saved with an older version of OpenRCT2, so there is no picture in it. Save it again in a newer version to get one." };
}

async function previewOf(f, b) {
  await colorsReady();
  const r = reader(b), name = r.text(), rating = r.int(), year = r.int(), month = r.int(); r.int(); r.skip(1 + 8); // the day, and the money
  const rides = r.int(), guests = r.int(), pictures = r.int(), each = r.int(), found = {};
  let at = r.at;
  for (let i = 0; i < pictures && i < 10; i++) {
    r.at = at;
    const kind = r.int(), w = r.int(), h = r.int(), n = r.int(), step = r.int() || 4, from = r.at;
    if (w > 0 && h > 0 && w * h <= n && from + w * h * step <= b.length) {
      const c = document.createElement("canvas"), px = new Uint8ClampedArray(w * h * 4);
      c.width = w; c.height = h;
      for (let j = 0; j < w * h; j++) { const x = b[from + j * step]; if (x) px.set([...usual[x], 255], j * 4); }
      c.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
      found[kind] = c;
    }
    at = each ? at + each : from + n * step;
  }
  // You can have many saves of one park, so those keep their file name as the title.
  const byFile = f.root === "parks", best = found[1] ?? found[0], big = (c) => framed(c, 711, 400);
  return {
    title: byFile ? "" : name, info: [byFile && name, `Year ${year + 1}, ${MONTHS[month] ?? ""}`, `${rides} ${rides === 1 ? "ride" : "rides"}`, `${guests} ${guests === 1 ? "guest" : "guests"}`, `park rating ${rating}`].filter(Boolean).join(" · "),
    image: best ? framed(best, 160, 112) : null,
    images: [...(found[1] ? [["shot", "The park when it was saved", big(found[1])]] : []), ...(found[0] ? [["map", "Map", big(found[0])]] : [])].map(([id, title, image]) => ({ id, title, image, full: image })),
  };
}

/** An older scenario: the second part has its name and the story. */
async function readOldScenario(f) {
  if (type(f.path) === "sea") return {};
  const b = toBytes(await call("fs.readBytes", { root: f.root, path: f.path, offset: 0, length: 4096 })), v = new DataView(b.buffer);
  const at = 5 + v.getUint32(1, true), info = openDat(new Uint8Array([...new Uint8Array(16), ...b.subarray(at)]));
  const t = (from, n) => { const p = info.subarray(from, from + n), z = p.indexOf(0); return new TextDecoder("windows-1252").decode(z < 0 ? p : p.subarray(0, z)).replace(/[\x00-\x1f]/g, "").trim(); };
  return info.length >= 0x188 ? { title: t(0x48, 64), about: t(0x88, 256) } : {};
}

/** A ride design: one packed piece, and the first bytes have the numbers that the game shows. */
async function readTrack(f) {
  const b = await readBytes(f.root, f.path);
  if (type(f.path) === "td4") return { info: "From the first RollerCoaster Tycoon" };
  const whole = new Uint8Array(21 + b.length - 4), v = new DataView(whole.buffer);
  whole[16] = 1; v.setUint32(17, b.length - 4, true); whole.set(b.subarray(0, -4), 21); // the last 4 bytes are a checksum
  const d = openDat(whole), n = new DataView(d.buffer), tenth = (x) => (x / 10).toFixed(1);
  if (d.length < 0xa3) throw new Error("This track is damaged.");
  const upside = d[0x58] & 31, ride = RIDES[d[0]] || "Unknown ride", golf = ride === "Mini Golf";
  return { info: `${ride} · excitement ${tenth(d[0x5b])} · intensity ${tenth(d[0x5c])} · nausea ${tenth(d[0x5d])}`,
    about: [`Size: ${d[0x80]} by ${d[0x81]} tiles`, n.getUint16(0x53, true) && `Length: ${n.getUint16(0x53, true)} m`, d[0x51] && `Fastest: ${Math.round((d[0x51] * 9) / 4 * 1.609)} km/h`, (d[0x59] & 63) && `Drops: ${d[0x59] & 63}`, upside && `${golf ? "Holes" : "Upside down"}: ${upside}${golf ? "" : upside === 1 ? " time" : " times"}`,
      `Vehicle: ${String.fromCharCode(...d.subarray(0x74, 0x7c)).trim()}`].filter(Boolean).join("\n") };
}

/** A whole screenshot is far too much for a line in a list. So we make a small one, and only load the real one when you open it. */
async function readShot(f) {
  const large = { root: f.root, path: f.path }, from = f.size < 5 << 20 ? await readBytes(f.root, f.path).then((b) => createImageBitmap(new Blob([b]))).catch(() => null) : null;
  if (!from) return { image: large, large };
  const info = `${from.width} by ${from.height}`, image = framed(from, 160, 112);
  from.close();
  return { image, large, info: `${info} · ${when(f.time)}` };
}

async function readPlugin(f) {
  const own = s.files.find((x) => x.root === "plugins" && x.path === f.path)?.ref, code = await call("fs.readText", { root: f.root, path: f.path }), at = code.lastIndexOf("registerPlugin(");
  // Close to where it signs up at the game. In a packed plugin the names can be somewhere else, then we only show the file name.
  const near = at < 0 ? "" : code.slice(at, at + 1500), say = (k) => near.match(new RegExp(`\\b${k}\\s*:\\s*(["'\`])(.{1,80}?)\\1`))?.[2];
  const by = near.match(/\bauthors\s*:\s*\[([^\]]{1,300})\]/)?.[1].replace(/["'`\s]+/g, " ").replace(/ ,/g, ",").trim() ?? say("authors");
  return { title: say("name") || own?.title, info: [say("version") && `version ${say("version")}`, by && `by ${by}`].filter(Boolean).join(" · ") };
}

async function readSequence(f) {
  const script = await call("fs.readInside", { root: f.root, path: f.path, name: "script.txt" }), parks = [...script.matchAll(/^\s*LOAD(?:SC)?\s+(.+)$/gim)].map((x) => x[1].trim());
  return { info: `${parks.length} ${parks.length === 1 ? "park" : "parks"}`, about: parks.join("\n") };
}
async function readPack(f) {
  const o = JSON.parse(await call("fs.readInside", { root: f.root, path: f.path, name: "manifest.json" })), t = (x) => (typeof x === "string" ? x : x?.["en-GB"] ?? "");
  return { title: t(o.strings?.name) || o.id, info: o.version ? `version ${o.version}` : "", about: t(o.strings?.description) };
}

/** The songs of a ride music object that are in the file itself. */
const songsOf = (o) => (o.json?.properties?.tracks ?? []).filter((t) => typeof t.source === "string" && /^[^$].*\.(ogg|flac|wav)$/i.test(t.source)).map((t) => ({ file: t.source, title: t.name || t.source.split("/").pop(), by: t.composer ?? "" }));

/** The first look at an object: what it is and its name. The picture comes later, only for the page you see. */
async function meet(f) {
  const old = known.get(mark(f));
  if (old) return old;
  const o = await readObject(f.root, f.path).catch(() => null), songs = o?.kind === "music" ? songsOf(o) : [];
  const got = o ? { kind: o.kind, id: o.id, title: o.title, songs, info: [OBJECTS[o.kind] ?? "Object", ...songs.slice(0, 1).map((x) => [x.title, x.by].filter(Boolean).join(" by ")), songs.length > 1 && `${songs.length} songs`].filter(Boolean).join(" · ") } : { kind: "?", title: "", info: "Couldn't read this file" };
  known.set(mark(f), got);
  return got;
}

/** Ten or so at a time, with a bar when it takes long. */
async function inPieces(all, label, job) {
  let last = 0;
  for (let i = 0; i < all.length; i += 12) {
    if (all.length > 24 && Date.now() - last > 150) { last = Date.now(); fb.step = { label: `${label}: ${i} of ${all.length}`, value: i / all.length }; draw(); }
    await Promise.all(all.slice(i, i + 12).map(job));
  }
  fb.step = null;
}

const shelf = () => SHELVES[fb.shelf];
/** What you see now: the folder, the kind and the words that you search for. */
function choose() {
  const words = fb.find.toLowerCase();
  fb.shown = (fb.list ?? []).filter((f) => (!fb.folder || folderOf(f) === (fb.folder === "." ? "" : fb.folder)) && (fb.shelf !== "objects" || !fb.kind || known.get(mark(f))?.kind === fb.kind)
    && (!words || `${f.path} ${known.get(mark(f))?.title ?? ""}`.toLowerCase().includes(words)));
}

/** One line: what it is, and its picture. */
async function readLine(f) {
  if (fb.shelf !== "objects") {
    const { image, images, large, ...rest } = await shelf().read(f).catch((e) => ({ about: `⚠ ${e.message}` }));
    known.set(mark(f), rest); pics.set(mark(f), { image, images, large });
    return;
  }
  const k = await meet(f), o = ramp && OBJECTS[k.kind] && !k.songs.length ? await readObject(f.root, f.path).catch(() => null) : null;
  pics.set(mark(f), { image: o && await thumb(o, f.root, f.path), paint: mk.paint });
}

let loading = false, moved = false;
/** Loads the lines close to your screen, and forgets the pictures of the others. You scroll on meanwhile? Then it goes on from there. */
async function loadNear() {
  moved = true;
  if (loading) return;
  loading = true;
  try {
    if (!ramp) asking = null;
    if (!(await colorsReady().then(() => true, () => false))) s.note = "Couldn't get the game's colors from GitHub, so there are no pictures for now.";
    while (moved) {
      moved = false;
      const { from, to } = nearOf("f:file"), lines = fb.shown.slice(from, to), keep = new Set(lines.map(mark)), middle = lines.length / 2;
      for (const k of pics.keys()) if (!keep.has(k)) pics.delete(k);
      // What you look at goes first, then the lines just outside your screen.
      const todo = lines.map((f, i) => [f, Math.abs(i - middle)]).filter(([f]) => { const p = pics.get(mark(f)); return !p || (fb.shelf === "objects" && p.paint !== mk.paint); }).sort((a, b) => a[1] - b[1]).map(([f]) => f);
      draw();
      for (let i = 0; i < todo.length && !moved; i += 8) { await Promise.all(todo.slice(i, i + 8).map(readLine)); draw(); }
    }
  } finally { loading = false; }
}

/** What is in every object file, so the next time you don't wait for that again. Only names, no pictures. */
const INDEX = "files.json";
async function remember() {
  const rows = fb.list.map((f) => [mark(f), known.get(mark(f))]).filter(([, k]) => k && k.kind !== "?");
  await call("fs.writeText", { root: "workshop", path: INDEX, text: JSON.stringify(rows) }).catch(() => {});
}
async function recall() {
  const rows = await call("fs.readText", { root: "workshop", path: INDEX }).then(JSON.parse).catch(() => []);
  if (Array.isArray(rows)) for (const [k, x] of rows) if (typeof x?.kind === "string" && Array.isArray(x.songs) && !known.has(k)) known.set(k, x);
}

async function openShelf() {
  const { root, types } = shelf();
  fb.list = (await walk(root, types)).filter((f) => fb.shelf !== "objects" || type(f.path) !== "json" || f.path.endsWith("object.json") || !f.path.includes("/"));
  // The newest first, but objects by name.
  fb.list.sort((a, b) => (fb.shelf === "objects" ? a.path.localeCompare(b.path) : b.time - a.time));
  if (fb.shelf === "objects") {
    if (!fb.recalled) { fb.recalled = true; await recall(); }
    const fresh = fb.list.filter((f) => !known.has(mark(f)));
    await inPieces(fresh, "Reading your objects", meet);
    if (fresh.length) await remember();
    fb.list.sort((a, b) => (known.get(mark(a))?.title || nameOf(a)).localeCompare(known.get(mark(b))?.title || nameOf(b)));
  }
  choose();
  loadNear(); // not awaited: you can already look around
}

/** Which of the rare subtabs have something in them. */
async function findShelves() {
  fb.have = [];
  for (const [id, x] of Object.entries(SHELVES)) if (x.rare && (await walk(x.root, x.types)).length) fb.have.push(id);
}

async function aboutFile(item) {
  const f = fb.list.find((x) => x.path === item), k = { ...known.get(mark(f)), ...pics.get(mark(f)) }, end = `File: ${f.path}\n${sizeOf(f.size)}, changed on ${when(f.time)}`;
  if (fb.shelf === "objects") {
    if (k.kind === "?") return { text: `This file is damaged, or a kind that OpenClient doesn't know.\n${end}`, images: [] };
    const a = await aboutObject({ path: f.path, kind: k.kind, title: k.title });
    return { ...a, text: [a.text, ...k.songs.map((x, i) => `Song ${i + 1}: ${[x.title, x.by].filter(Boolean).join(" by ")}`), `${sizeOf(f.size)}, changed on ${when(f.time)}`].join("\n") };
  }
  return { text: [k.info, k.about, end].filter(Boolean).join("\n"), images: k.images ?? (k.large ? [{ id: "1", title: k.title || nameOf(f), image: k.large, full: k.large }] : []) };
}

/** Gives the songs of an object to OpenClient's music player. That one goes on by itself, also when you leave this page. */
const listen = (f) => { const k = known.get(mark(f)); return call("sound.play", { root: f.root, path: f.path, item: f.path, title: k.title, songs: k.songs.map((x) => ({ name: x.file, title: x.title, by: x.by })) }); };

function filesTab(status) {
  if (!fb.can) return [{ type: "text", text: "To look through your files here you need the newest version of OpenClient." }];
  const show = Object.entries(SHELVES).filter(([id, x]) => !x.rare || fb.have.includes(id) || id === fb.shelf), all = fb.shown;
  const blocks = [{ type: "tabs", id: "f:shelf", value: fb.shelf, options: show.map(([id, x]) => ({ id, title: x.title })) }, ...status, ...(fb.step ? [{ type: "progress", ...fb.step }] : [])];
  if (!fb.list) return [...blocks, { type: "button", id: "f:load", label: `Show ${shelf().title.toLowerCase()}`, main: true }];
  if (!fb.list.length) return [...blocks, { type: "text", text: `You have no ${shelf().title.toLowerCase()} in OpenRCT2's folder yet.` }, { type: "button", id: "f:load", label: "Look again" }];
  const folders = new Map(); for (const f of fb.list) folders.set(folderOf(f), (folders.get(folderOf(f)) ?? 0) + 1);
  if (folders.size > 1) blocks.push({ type: "select", id: "f:folder", label: "Folder", value: fb.folder, options: [{ id: "", title: `All folders (${fb.list.length})` }, ...[...folders].sort().map(([p, n]) => ({ id: p || ".", title: `${p || "Not in a folder"} (${n})` }))] });
  if (fb.shelf === "objects") {
    const kinds = new Map(); for (const f of fb.list) { const k = known.get(mark(f))?.kind; if (OBJECTS[k]) kinds.set(k, (kinds.get(k) ?? 0) + 1); }
    if (kinds.size > 1) blocks.push({ type: "select", id: "f:kind", label: "Kind", value: fb.kind, options: [{ id: "", title: "Everything" }, ...Object.keys(OBJECTS).filter((k) => kinds.has(k)).map((k) => ({ id: k, title: `${OBJECTS[k]} (${kinds.get(k)})` }))] });
  }
  blocks.push({ type: "input", id: "f:find", label: "Search", value: fb.find });
  if (!all.length) blocks.push({ type: "text", text: "Nothing found." });
  const files = shelf().title.toLowerCase();
  if (all.length) blocks.push({ type: "text", text: all.length === fb.list.length ? `${all.length} ${files}` : `${all.length} of ${fb.list.length} ${files}` });
  // Above the list, because the end of a long list is far away.
  blocks.push({ type: "button", id: "f:load", label: "Look again" });
  blocks.push(longList("f:file", [fb.shelf, fb.folder, fb.kind, fb.find].join("|"), all, (f) => {
    const k = known.get(mark(f)) ?? {}, now = fb.shelf === "objects" && fb.music?.item === f.path ? k.songs?.[fb.music.n] : null, key = `f:file|${f.path}`;
    return { id: f.path, title: k.title || nameOf(f), subtitle: now ? `♪ ${fb.music.paused ? "Paused" : "Now playing"}: ${now.title}${k.songs.length > 1 ? ` (${fb.music.n + 1} of ${k.songs.length})` : ""}` : k.info || [folderOf(f), when(f.time)].filter(Boolean).join(" · "),
      image: pics.get(mark(f))?.image ?? null, action: now ? "Stop music" : k.songs?.length ? "♪ Listen" : shelf().play ? "Open in game" : "",
      more: [{ id: "folder", label: "Folder" }, { id: "delete", label: "Delete" }], open: !!s.open[key], details: s.open[key] };
  }));
  return blocks;
}

/** Something was used on the tab "Your files". */
async function browse(what, { item, value, action }) {
  if (what === "shelf") { Object.assign(fb, { shelf: value, list: null, shown: [], folder: "", kind: "", find: "" }); delete nearby["f:file"]; return work("Looking...", openShelf); }
  if (what === "load") return work("Looking...", async () => { await findShelves(); await openShelf(); });
  if (what === "folder" || what === "kind" || what === "find") { fb[what] = value; delete nearby["f:file"]; choose(); return loadNear(); }
  if (what !== "file") return;
  const f = fb.list.find((x) => x.path === item);
  if (action === "folder") return work("", () => call("ui.openFolder", { root: f.root, path: f.path }));
  if (action === "delete") return work("", async () => { if (await call("fs.delete", { root: f.root, paths: [f.path] })) { fb.list = fb.list.filter((x) => x !== f); choose(); await loadFiles(); await loadOwn(); loadNear(); } });
  if (shelf().play) return work("Starting OpenRCT2...", () => call("process.launch", { args: [`{${f.root}}/${f.path}`] }));
  return work("", () => (fb.music?.item === f.path ? call("sound.stop") : listen(f)));
}

// ------------------------------------------------------------------ screen

function draw() {
  const { plugins: p, ne: n, rctgo: r, space: x } = s, mine = groups(), missing = mine.filter((g) => g.kind !== "rctgo" && g.files.some((f) => !f.here));
  const status = [...(s.busy ? [{ type: "text", text: s.busy }] : []), ...(s.error ? [{ type: "text", text: `⚠ ${s.error}` }] : []), ...(s.note ? [{ type: "text", text: s.note }] : [])];
  const pages = (id, now, first, more) => [...(now > first ? [{ type: "button", id: `${id}:prev`, label: "Previous page" }] : []), ...(more ? [{ type: "button", id: `${id}:next`, label: "Next page" }] : [])];
  const have = (key) => mine.some((g) => g.key === key);
  const more = (list, id) => ({ open: !!s.open[`${list}|${id}`], details: s.open[`${list}|${id}`] });
  const pluginHere = (title) => mine.some((g) => g.kind === "plugin" && g.title === title);
  openclient.render({
    badge: mine.length ? `${mine.length} add-ons` : "",
    tabs: [
      { id: "plugins", title: "Plugins", blocks: [
        { type: "select", id: "p:sort", label: "Sort by", value: p.sort, options: [{ id: "rating", title: "Most stars" }, { id: "new", title: "Newest" }, { id: "updated", title: "Recently updated" }] },
        { type: "input", id: "p:search", label: "Search plugins", value: p.query }, ...status,
        ...(p.list ? [] : [{ type: "button", id: "p:load", label: "Show plugins" }]),
        { type: "list", id: "plugin", items: (p.list ?? []).map((x) => ({ id: x.path, title: x.title, subtitle: [x.about, x.by, x.stars && `★ ${x.stars}`].filter(Boolean).join(" · "), action: pluginHere(x.title) ? "Install again" : "Install", more: [{ id: "page", label: "Page" }] })) },
        ...(p.list ? pages("p", p.page, 0, p.more) : []),
        { type: "text", text: "From openrct2plugins.org. Plugins are made by the community and can change how your game works." },
      ] },
      { id: "ne", title: "New Element", blocks: [
        { type: "select", id: "n:sort", label: "Sort by", value: n.sort, options: [{ id: "popular", title: "Popular" }, { id: "newest", title: "Newest" }, { id: "score", title: "Score" }, { id: "oldest", title: "Oldest" }] },
        { type: "input", id: "n:search", label: "Search parks", value: n.query }, ...status,
        ...(n.list ? [] : [{ type: "button", id: "n:load", label: "Show parks" }]),
        { type: "list", id: "nepark", items: (n.list ?? []).map((x) => ({ id: x.stub, title: x.title, subtitle: x.about, action: have(x.stub) ? "Open in game" : x.file ? "Download" : "", more: [{ id: "page", label: "Page" }], image: x.image, ...more("nepark", x.stub) })) },
        ...(n.list ? pages("n", n.page, 1, n.more) : []),
      ] },
      { id: "rctgo", title: "RCTgo", blocks: [
        { type: "select", id: "r:kind", label: "Show", value: r.kind, options: Object.entries(RCTGO_KINDS).map(([id, title]) => ({ id, title })) },
        { type: "select", id: "r:game", label: "Made for", value: r.game, options: [{ id: "openrct2", title: "OpenRCT2" }, { id: "rct2", title: "RollerCoaster Tycoon 2" }, ...(r.kind === "custom-scenery" ? [] : [{ id: "rct1", title: "The first RollerCoaster Tycoon" }])] },
        { type: "select", id: "r:sort", label: "Sort by", value: r.sort, options: [{ id: "date", title: "Newest" }, { id: "downloads", title: "Most downloads" }, { id: "likes", title: "Most likes" }] },
        ...(s.numbers ? [] : [{ type: "text", text: "With the newest version of OpenClient you can download these right here. For now: open a page, download it there, and add the file." }]),
        { type: "button", id: "r:add", label: "Add a downloaded file" }, ...status,
        ...(r.list ? [] : [{ type: "button", id: "r:load", label: `Show ${RCTGO_KINDS[r.kind].toLowerCase()}` }]),
        { type: "list", id: "rctgopark", items: (r.list ?? []).map((x) => {
          const g = mine.find((m) => m.key === x.link), here = g?.files.some((f) => f.here);
          return { id: x.link, title: x.title, subtitle: here ? `Installed: ${contents(g.files)}` : x.by, action: !s.numbers ? "Open page" : toPlay(g) ? "Open in game" : here ? "Download again" : "Download",
            more: s.numbers ? [{ id: "page", label: "Page" }] : [], image: x.image, ...more("rctgopark", x.link) };
        }) },
        ...(r.list ? pages("r", r.page, 1, r.list.length > 0) : [{ type: "button", id: "r:site", label: "Open rctgo.com" }]),
      ] },
      { id: "space", title: "RCTSpace", blocks: [
        { type: "text", text: "Scenery, scenarios, tracks and parks from the 2000s, made by the people of RCT*Mart and kept by RCTSpace." },
        { type: "select", id: "x:sort", label: "Department", value: x.sort, options: DEPARTMENTS }, ...status,
        ...(s.spread ? [] : [{ type: "text", text: "You can look around, but to install these you first need the newest version of OpenClient." }]),
        ...(x.list ? [] : [{ type: "button", id: "x:load", label: "Show downloads" }]),
        { type: "list", id: "spacepack", items: (x.list ?? []).map((y) => {
          const g = mine.find((m) => m.key === y.id), can = s.spread && y.file && !y.rct3;
          return { id: y.id, title: y.title, subtitle: y.rct3 ? "For RollerCoaster Tycoon 3, so it doesn't work in OpenRCT2" : g ? `Installed: ${contents(g.files)}` : y.size,
            action: toPlay(g) ? "Open in game" : can ? (g ? "Install again" : "Install") : "", image: pic(y.small), ...more("spacepack", y.id) };
        }) },
        ...(x.list ? pages("x", x.page, 1, x.more) : []),
        { type: "button", id: "x:site", label: "Open the website" },
      ] },
      { id: "files", title: "Your files", blocks: filesTab(status) },
      { id: "make", title: "Make your own", blocks: makeTab(status) },
      { id: "mine", title: "My downloads", blocks: [
        ...status,
        ...(missing.length ? [{ type: "text", text: `${missing.length} aren't on this computer yet, for example because you restored a backup.` }, { type: "button", id: "missing", label: "Download them again" }] : []),
        ...(mine.some((g) => g.kind === "plugin") ? [{ type: "button", id: "update", label: "Update plugins" }] : []),
        ...(mine.length ? [] : [{ type: "text", text: "Nothing yet." }]),
        { type: "list", id: "mine", items: mine.map((g) => ({ id: g.key, title: g.title ?? g.key, subtitle: g.kind === "plugin" ? `Plugin · ${g.tag}` : g.kind === "rctspace" ? `RCTSpace · ${contents(g.files)}` : g.kind === "rctgo" ? `RCTgo · ${contents(g.files)}` : `Park${g.by ? ` · by ${g.by}` : ""}`, action: toPlay(g) ? "Open in game" : g.kind === "rctgo" && g.files.some((f) => !f.here) ? "Download" : "", more: [{ id: "remove", label: "Remove" }] })) },
      ] },
    ],
  });
}

function play(key) {
  const f = toPlay(groups().find((g) => g.key === key));
  if (!f) throw new Error("That file is gone. Download it again.");
  return call("process.launch", { args: [`{${f.root}}/${f.path}`] });
}
const open = (url) => call("ui.openUrl", { url });

// Another song, a pause, or null when the music is over.
openclient.on("music", (m) => { fb.music = m; draw(); });

openclient.on("action", async ({ id, item, value, action, open: on, near: lines }) => {
  if (lines) { nearby[id] = lines; return id === "f:file" ? loadNear() : draw(); }
  if (typeof on === "boolean") return toggle(id, item, on);
  if (s.busy) return;
  const [tab, what] = id.split(":");
  const part = { p: ["plugins", loadPlugins, 0], n: ["ne", loadNe, 1], r: ["rctgo", loadRctgo, 1], x: ["space", loadSpace, 1] }[tab];
  if (id === "r:add") return work("Choose a park file...", async () => { const f = await call("fs.import", { root: "parks", path: "RCTgo", types: PARK_TYPES }); if (f) s.note = `Added ${f.map((x) => x.split("/").pop()).join(", ")}. You find it in OpenRCT2 under Load Game > RCTgo.`; });
  if (id === "r:site") return work("", () => open(`${RCTGO}/downloads/${s.rctgo.kind}/${s.rctgo.game}`));
  if (tab === "m") return make(what, id.split(":").slice(2), { item, value, action });
  if (tab === "f") return browse(what, { item, value, action });
  if (id === "x:site") return work("", () => open(`${SPACE}/downloads/index.html`));
  if (part && what) {
    const [name, load, first] = part, x = s[name];
    if (what === "sort") { x.sort = value; x.query = ""; x.page = first; }
    if (what === "kind" || what === "game") { x[what] = value; x.page = first; if (x.kind === "custom-scenery" && x.game === "rct1") x.game = "openrct2"; }
    if (what === "search") { x.query = value; x.page = first; }
    if (what === "next") x.page++;
    if (what === "prev") x.page--;
    return work("Loading...", load);
  }
  if (id === "plugin") {
    if (action === "page") return work("", () => open(PLUGINS + item));
    const { title } = s.plugins.list.find((x) => x.path === item);
    return work(`Installing ${title}...`, async () => installPlugin(await repoOf(item), title));
  }
  if (id === "nepark") {
    if (action === "page") return work("", () => open(`https://www.nedesigns.com/park/${encodeURIComponent(item)}`));
    return groups().some((g) => g.key === item) ? work("Starting OpenRCT2...", () => play(item)) : work("Downloading...", () => installNe(item));
  }
  if (id === "rctgopark") {
    if (action === "page" || !s.numbers) return work("", () => open(item));
    if (toPlay(groups().find((g) => g.key === item))) return work("Starting OpenRCT2...", () => play(item));
    const { title } = s.rctgo.list.find((x) => x.link === item);
    return work(`Downloading ${title}...`, () => installRctgo(item, title));
  }
  if (id === "spacepack") {
    if (toPlay(groups().find((g) => g.key === item))) return work("Starting OpenRCT2...", () => play(item));
    const { title } = s.space.list.find((x) => x.id === item);
    return work(`Installing ${title}...`, () => installSpace(item, title));
  }
  if (id === "missing") return work("Downloading...", async () => { for (const g of groups().filter((x) => x.kind !== "rctgo" && x.files.some((f) => !f.here))) await again(g); });
  if (id === "update") return work("Looking for updates...", updatePlugins);
  if (id === "mine") {
    const g = groups().find((x) => x.key === item);
    if (action !== "remove" && !toPlay(g)) return work("Downloading...", () => again(g));
    if (action !== "remove") return work("Starting OpenRCT2...", () => play(item));
    return work("Removing...", async () => { await remove(groups().find((g) => g.key === item).files); await loadFiles(); });
  }
});
openclient.on("refresh", () => { if (!s.busy) loadFiles().then(draw); });
work("", async () => { 
  const info = await call("system.info");
  s.spread = !!info.roots; s.numbers = !!info.finalName; mk.can = !!info.make; mk.inside = !!info.inside; fb.can = !!info.player;
  await loadFiles();
  if (!mk.can) return;
  // Songs of something that you never finished.
  const left = (await call("files.list")).filter((f) => f.root === "workshop");
  if (left.length) await remove(left).catch(() => {});
  await loadMaker();
  if (fb.can) await findShelves();
});
