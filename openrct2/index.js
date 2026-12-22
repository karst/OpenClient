// Plugins and parks for OpenRCT2, from three community sites.
//
//   openrct2plugins.org  a directory of plugins. The plugins themselves are on GitHub.
//   nedesigns.com        New Element. Its website uses a public data service, and so do we.
//   rctgo.com            RCTgo. It asks programs not to use its download links, so for those we open
//                        the page in your browser. "Add a downloaded file" then puts it in the game.
//
// We only load a page when you ask for it, one at a time.

const PLUGINS = "https://openrct2plugins.org", NE = "https://api.nedesigns.com", RCTGO = "https://rctgo.com";
const PARK_TYPES = ["park", "sv6", "sc6", "sv4", "sc4"];

/** Everything the screen depends on. Change it, then call draw(). */
const s = {
  busy: "", error: "", note: "", files: [],
  plugins: { sort: "rating", query: "", page: 0, more: false, list: null },
  ne: { sort: "popular", query: "", page: 1, more: false, list: null },
  rctgo: { page: 1, list: null },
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
  n.list = r.parks.map((p) => ({ stub: p.stub, title: p.name, file: p.hasFile, about: [p.game, p.creators?.map((c) => c.username).join(", "), p.dateTs && new Date(p.dateTs * 1000).getFullYear()].filter(Boolean).join(" · ") }));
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

// ------------------------------------------------------------------ RCTgo

async function loadRctgo() {
  const url = `${RCTGO}/downloads/parks/openrct2${s.rctgo.page > 1 ? `/sort/date/desc/${s.rctgo.page}` : ""}`;
  const seen = new Map();
  // Every park is linked a few times (picture, title). The link with text is its name.
  for (const a of (await page(url)).querySelectorAll('a[href*="/downloads/view/"]')) {
    const link = new URL(a.getAttribute("href"), RCTGO).href.split("#")[0], name = a.getAttribute("title") || text(a);
    if (!seen.get(link)) seen.set(link, name);
  }
  s.rctgo.list = [...seen].map(([link, name]) => ({ link, title: name || decodeURIComponent(link.split("/").pop()).replace(/\.\d+$/, "").replace(/-/g, " ") }));
}

// ------------------------------------------------------------------ what you have

/** One line per download, even if it came with several files. */
function groups() {
  const g = new Map();
  for (const f of s.files) { const k = f.ref?.repo ?? f.ref?.stub ?? f.path; if (!g.has(k)) g.set(k, { key: k, ...f.ref, files: [] }); g.get(k).files.push(f); }
  return [...g.values()].sort((a, b) => String(a.title).localeCompare(String(b.title)));
}
const again = (g) => (g.kind === "plugin" ? installPlugin(g.repo, g.title) : installNe(g.stub));

async function updatePlugins() {
  const done = [];
  for (const g of groups().filter((x) => x.kind === "plugin")) {
    if ((await latest(g.repo)).tag !== g.tag || g.files.some((f) => !f.here)) { await installPlugin(g.repo, g.title); done.push(g.title); }
  }
  s.note = done.length ? `Updated: ${done.join(", ")}` : "All plugins are up to date.";
}

// ------------------------------------------------------------------ screen

function draw() {
  const { plugins: p, ne: n, rctgo: r } = s, mine = groups(), missing = mine.filter((g) => g.files.some((f) => !f.here));
  const status = [...(s.busy ? [{ type: "text", text: s.busy }] : []), ...(s.error ? [{ type: "text", text: `⚠ ${s.error}` }] : []), ...(s.note ? [{ type: "text", text: s.note }] : [])];
  const pages = (id, now, first, more) => [...(now > first ? [{ type: "button", id: `${id}:prev`, label: "Previous page" }] : []), ...(more ? [{ type: "button", id: `${id}:next`, label: "Next page" }] : [])];
  const have = (key) => mine.some((g) => g.key === key);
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
        { type: "list", id: "nepark", items: (n.list ?? []).map((x) => ({ id: x.stub, title: x.title, subtitle: x.about, action: have(x.stub) ? "Play" : x.file ? "Download" : "", more: [{ id: "page", label: "Page" }] })) },
        ...(n.list ? pages("n", n.page, 1, n.more) : []),
      ] },
      { id: "rctgo", title: "RCTgo", blocks: [
        { type: "text", text: "Open a park's page, download it there, and then add the file here." },
        { type: "button", id: "r:add", label: "Add a downloaded file" }, ...status,
        ...(r.list ? [] : [{ type: "button", id: "r:load", label: "Show parks" }]),
        { type: "list", id: "rctgopark", items: (r.list ?? []).map((x) => ({ id: x.link, title: x.title, action: "Open page" })) },
        ...(r.list ? pages("r", r.page, 1, r.list.length > 0) : [{ type: "button", id: "r:site", label: "Open rctgo.com" }]),
      ] },
      { id: "mine", title: "My downloads", blocks: [
        ...status,
        ...(missing.length ? [{ type: "text", text: `${missing.length} aren't on this computer yet, for example because you restored a backup.` }, { type: "button", id: "missing", label: "Download them again" }] : []),
        ...(mine.some((g) => g.kind === "plugin") ? [{ type: "button", id: "update", label: "Update plugins" }] : []),
        ...(mine.length ? [] : [{ type: "text", text: "Nothing yet." }]),
        { type: "list", id: "mine", items: mine.map((g) => ({ id: g.key, title: g.title ?? g.key, subtitle: g.kind === "plugin" ? `Plugin · ${g.tag}` : `Park${g.by ? ` · by ${g.by}` : ""}`, action: g.kind === "ne" && g.files.some((f) => f.here) ? "Play" : "", more: [{ id: "remove", label: "Remove" }] })) },
      ] },
    ],
  });
}

function play(key) {
  const f = groups().find((g) => g.key === key)?.files.find((x) => x.here);
  if (!f) throw new Error("That file is gone. Download it again.");
  return call("process.launch", { args: [`{parks}/${f.path}`] });
}
const open = (url) => call("ui.openUrl", { url });

openclient.on("action", async ({ id, item, value, action }) => {
  if (s.busy) return;
  const [tab, what] = id.split(":");
  const part = { p: ["plugins", loadPlugins, 0], n: ["ne", loadNe, 1], r: ["rctgo", loadRctgo, 1] }[tab];
  if (id === "r:add") return work("Choose a park file...", async () => { const f = await call("fs.import", { root: "parks", path: "RCTgo", types: PARK_TYPES }); if (f) s.note = `Added ${f.map((x) => x.split("/").pop()).join(", ")}. You find it in OpenRCT2 under Load Game > RCTgo.`; });
  if (id === "r:site") return work("", () => open(`${RCTGO}/downloads/parks/openrct2`));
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
  if (id === "missing") return work("Downloading...", async () => { for (const g of groups().filter((x) => x.files.some((f) => !f.here))) await again(g); });
  if (id === "update") return work("Looking for updates...", updatePlugins);
  if (id === "mine") {
    if (action !== "remove") return work("Starting OpenRCT2...", () => play(item));
    return work("Removing...", async () => { for (const f of groups().find((g) => g.key === item).files) await call("fs.remove", { root: f.root, path: f.path }); await loadFiles(); });
  }
});
openclient.on("refresh", () => { if (!s.busy) loadFiles().then(draw); });
work("", loadFiles);
