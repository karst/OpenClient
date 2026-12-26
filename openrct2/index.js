// Plugins and parks for OpenRCT2, from four community sites.
//
//   openrct2plugins.org  a directory of plugins. The plugins themselves are on GitHub.
//   nedesigns.com        New Element. Its website uses a public data service, and so do we.
//   rctgo.com            RCTgo. It asks programs not to use its download links, so for those we open
//                        the page in your browser. "Add a downloaded file" then puts it in the game.
//   rctspace.com         RCTSpace keeps the downloads of RCT*Mart: scenery, scenarios, tracks and parks from the 2000s.
//                        Its site is plain pages with a table on them, so we read those tables.
//
// We only load a page when you ask for it, one at a time.

const PLUGINS = "https://openrct2plugins.org", NE = "https://api.nedesigns.com", RCTGO = "https://rctgo.com", SPACE = "https://rctmart.rctspace.com";
const PARK_TYPES = ["park", "sv6", "sc6", "sv4", "sc4"];
/** Which folder of OpenRCT2 every file type belongs in. A pack can have all of them. */
const PLACES = { dat: "objects", pob: "objects", parkobj: "objects", sc6: "scenarios", sc4: "scenarios", sv6: "parks", sv4: "parks", park: "parks", td6: "tracks", td4: "tracks" };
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
  rctgo: { page: 1, list: null },
  space: { sort: "uces", page: 1, more: false, list: null },
  /** What is open under a chevron: "ne|<park>" -> { text, images }. */
  open: {},
  /** Can this version of OpenClient spread one download over several folders? */
  spread: false,
};

const call = openclient.call;
async function work(text, job) {
  s.busy = text; s.error = ""; s.note = ""; draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const page = async (url) => new DOMParser().parseFromString(await call("net.fetch", { url }), "text/html");
const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";
const safeName = (n) => n.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").slice(0, 80) || "park";
const loadFiles = async () => { s.files = await call("files.list"); };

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
  const url = `${RCTGO}/downloads/parks/openrct2${s.rctgo.page > 1 ? `/sort/date/desc/${s.rctgo.page}` : ""}`;
  const seen = new Map();
  for (const a of (await page(url)).querySelectorAll('a[href*="/downloads/view/"]')) {
    const link = new URL(a.getAttribute("href"), RCTGO).href.split("#")[0], img = a.querySelector("img[data-src]"), old = seen.get(link) ?? {};
    // The visible name is cut off when it's long. The picture has all of it.
    const title = img?.getAttribute("alt") || a.getAttribute("title") || text(a.querySelector(".browse__item__title") ?? a);
    seen.set(link, { title: old.title || title, by: old.by || text(a.querySelector(".browse__item__author")), image: old.image ?? pic(img?.getAttribute("data-src")) });
  }
  s.rctgo.list = [...seen].map(([link, x]) => ({ ...x, link, title: x.title || decodeURIComponent(link.split("/").pop()).replace(/\.\d+$/, "").replace(/-/g, " ") }));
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
  const has = (root) => files.some((f) => f.root === root);
  const where = [has("objects") && "scenery under Object Selection", has("scenarios") && "scenarios under New Game", has("tracks") && "tracks when you build that ride", has("parks") && "parks under Load Game > RCTSpace"].filter(Boolean);
  s.note = `${title} is installed: ${contents(files)}. In OpenRCT2 you find ${where.join(", ")}.`;
}

// ------------------------------------------------------------------ what you have

/** One line per download, even if it came with several files. */
function groups() {
  const g = new Map();
  for (const f of s.files) { const k = f.ref?.repo ?? f.ref?.stub ?? f.ref?.id ?? f.path; if (!g.has(k)) g.set(k, { key: k, ...f.ref, files: [] }); g.get(k).files.push(f); }
  return [...g.values()].sort((a, b) => String(a.title).localeCompare(String(b.title)));
}
const again = (g) => (g.kind === "plugin" ? installPlugin(g.repo, g.title) : g.kind === "rctspace" ? installSpace(g.id, g.title) : installNe(g.stub));

/** The park or scenario to start. A pack with more than one has no Play button: you choose in the game. */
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
    if (list === "spacepack") { const x = s.space.list.find((y) => y.id === item); found = { text: x.about, images: x.small || x.large ? [shot("1", x.title, x.large ?? x.small)] : [] }; }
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

// ------------------------------------------------------------------ screen

function draw() {
  const { plugins: p, ne: n, rctgo: r, space: x } = s, mine = groups(), missing = mine.filter((g) => g.files.some((f) => !f.here));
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
        { type: "list", id: "nepark", items: (n.list ?? []).map((x) => ({ id: x.stub, title: x.title, subtitle: x.about, action: have(x.stub) ? "Play" : x.file ? "Download" : "", more: [{ id: "page", label: "Page" }], image: x.image, ...more("nepark", x.stub) })) },
        ...(n.list ? pages("n", n.page, 1, n.more) : []),
      ] },
      { id: "rctgo", title: "RCTgo", blocks: [
        { type: "text", text: "Open a park's page, download it there, and then add the file here." },
        { type: "button", id: "r:add", label: "Add a downloaded file" }, ...status,
        ...(r.list ? [] : [{ type: "button", id: "r:load", label: "Show parks" }]),
        { type: "list", id: "rctgopark", items: (r.list ?? []).map((x) => ({ id: x.link, title: x.title, subtitle: x.by, action: "Open page", image: x.image, ...more("rctgopark", x.link) })) },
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
            action: toPlay(g) ? "Play" : can ? (g ? "Install again" : "Install") : "", image: pic(y.small), ...more("spacepack", y.id) };
        }) },
        ...(x.list ? pages("x", x.page, 1, x.more) : []),
        { type: "button", id: "x:site", label: "Open the website" },
      ] },
      { id: "mine", title: "My downloads", blocks: [
        ...status,
        ...(missing.length ? [{ type: "text", text: `${missing.length} aren't on this computer yet, for example because you restored a backup.` }, { type: "button", id: "missing", label: "Download them again" }] : []),
        ...(mine.some((g) => g.kind === "plugin") ? [{ type: "button", id: "update", label: "Update plugins" }] : []),
        ...(mine.length ? [] : [{ type: "text", text: "Nothing yet." }]),
        { type: "list", id: "mine", items: mine.map((g) => ({ id: g.key, title: g.title ?? g.key, subtitle: g.kind === "plugin" ? `Plugin · ${g.tag}` : g.kind === "rctspace" ? `RCTSpace · ${contents(g.files)}` : `Park${g.by ? ` · by ${g.by}` : ""}`, action: toPlay(g) ? "Play" : "", more: [{ id: "remove", label: "Remove" }] })) },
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

openclient.on("action", async ({ id, item, value, action, open: on }) => {
  if (typeof on === "boolean") return toggle(id, item, on);
  if (s.busy) return;
  const [tab, what] = id.split(":");
  const part = { p: ["plugins", loadPlugins, 0], n: ["ne", loadNe, 1], r: ["rctgo", loadRctgo, 1], x: ["space", loadSpace, 1] }[tab];
  if (id === "r:add") return work("Choose a park file...", async () => { const f = await call("fs.import", { root: "parks", path: "RCTgo", types: PARK_TYPES }); if (f) s.note = `Added ${f.map((x) => x.split("/").pop()).join(", ")}. You find it in OpenRCT2 under Load Game > RCTgo.`; });
  if (id === "r:site") return work("", () => open(`${RCTGO}/downloads/parks/openrct2`));
  if (id === "x:site") return work("", () => open(`${SPACE}/downloads/index.html`));
  if (part && what) {
    const [name, load, first] = part, x = s[name];
    if (what === "sort") { x.sort = value; x.query = ""; x.page = first; }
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
  if (id === "rctgopark") return work("", () => open(item));
  if (id === "spacepack") {
    if (toPlay(groups().find((g) => g.key === item))) return work("Starting OpenRCT2...", () => play(item));
    const { title } = s.space.list.find((x) => x.id === item);
    return work(`Installing ${title}...`, () => installSpace(item, title));
  }
  if (id === "missing") return work("Downloading...", async () => { for (const g of groups().filter((x) => x.files.some((f) => !f.here))) await again(g); });
  if (id === "update") return work("Looking for updates...", updatePlugins);
  if (id === "mine") {
    if (action !== "remove") return work("Starting OpenRCT2...", () => play(item));
    return work("Removing...", async () => { await remove(groups().find((g) => g.key === item).files); await loadFiles(); });
  }
});
openclient.on("refresh", () => { if (!s.busy) loadFiles().then(draw); });
work("", async () => { s.spread = !!(await call("system.info")).roots; await loadFiles(); });
