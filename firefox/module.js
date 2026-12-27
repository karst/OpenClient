// Firefox with OpenClient's controller extension, and tiles for websites.
//
// This file is the start of index.js. After a change, run `node firefox/make.mjs`: it puts the extension (the folder
// "extension") behind it, because a module is one file.
//
// How it works:
//   1. Firefox gets its own folder ("profile"), so the Firefox that you already have never sees any of this.
//   2. In there we put the extension, and a file with settings (user.js). See prepare().
//   3. Firefox always starts with "--kiosk", which hides everything around the page. A tile adds the address of the website.

const ID = "controls@openclient";
/** Firefox normally makes up this number. We choose it, so a tile knows the address of our own page. */
const UUID = "0c1a5e0c-2f5b-4b52-9d1e-6f70656e636c", OURS = `moz-extension://${UUID}`;

const SETTINGS = {
  // Our extension isn't in Mozilla's store. Only the long-term version of Firefox (ESR) lets you choose this.
  "xpinstall.signatures.required": false, "extensions.autoDisableScopes": 0, "extensions.experiments.enabled": true,
  // Firefox's normal list of its own websites where extensions may not come. The first version of this module emptied it.
  // Our extension may come there in another way, see onStartup in extension/api/api.js.
  "extensions.webextensions.restrictedDomains": "accounts-static.cdn.mozilla.net,accounts.firefox.com,addons.cdn.mozilla.net,addons.mozilla.org,api.accounts.firefox.com,content.cdn.mozilla.net,discovery.addons.mozilla.org,oauth.accounts.firefox.com,profile.accounts.firefox.com,support.mozilla.org,sync.services.mozilla.com",
  // Protected videos, like on Netflix, and starting them without asking.
  "media.eme.enabled": true, "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0,
  // Small windows of Firefox itself don't listen to a controller, so they stay away.
  "full-screen-api.warning.timeout": 0, "full-screen-api.warning.delay": 0, "permissions.default.desktop-notification": 2, "permissions.default.geo": 2,
  // Windows: keep drawing, also when another window was on top for a moment. Firefox's own test tools do the same.
  "widget.windows.window_occlusion_tracking.enabled": false,
  "security.insecure_field_warning.contextual.enabled": false, // a small window over the password box of your own server
  "dom.disable_beforeunload": true, "signon.rememberSignons": false, "media.videocontrols.picture-in-picture.video-toggle.enabled": false,
  "browser.translations.automaticallyPopup": false, "browser.tabs.warnOnClose": false, "browser.warnOnQuit": false, "browser.warnOnQuitShortcut": false,
  "browser.aboutwelcome.enabled": false, "browser.preonboarding.enabled": false, "termsofuse.bypassNotification": true, "browser.shell.checkDefaultBrowser": false,
  "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons": false, "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features": false,
  "datareporting.policy.dataSubmissionEnabled": false, "datareporting.healthreport.uploadEnabled": false, "app.normandy.enabled": false,
  // After "Force close" there's no page that asks what to do with the old tabs.
  "browser.sessionstore.resume_from_crash": false, "toolkit.startup.max_resumed_crashes": -1,
  "browser.startup.page": 1, "browser.startup.homepage": `${OURS}/start.html`, "browser.startup.couldRestoreSession.count": -1, "browser.toolbars.bookmarks.visibility": "never",
};

const IDEAS = [
  ["netflix", "Netflix", "https://www.netflix.com/browse"], ["disneyplus", "Disney+", "https://www.disneyplus.com/"], ["skyshowtime", "SkyShowtime", "https://www.skyshowtime.com/"],
  ["crunchyroll", "Crunchyroll", "https://www.crunchyroll.com/"], ["primevideo", "Prime Video", "https://www.primevideo.com/"], ["videoland", "Videoland", "https://www.videoland.com/"],
  ["jellyfin", "Jellyfin", ""], ["plex", "Plex", "https://app.plex.tv/"], ["hbomax", "HBO Max", "https://www.hbomax.com/"], ["youtube", "YouTube", "https://www.youtube.com/"],
  ["appletv", "Apple TV", "https://tv.apple.com/"], ["npo", "NPO Start", "https://npo.nl/start"], ["viaplay", "Viaplay", "https://viaplay.com/"], ["twitch", "Twitch", "https://www.twitch.tv/"],
].map(([id, title, url]) => ({ id, title, url }));

/** Extensions that go well with a controller. `id` is the name that Mozilla's store uses. Facts checked there on 27 December 2026. */
const EXTENSIONS = [
  ["uBlock0@raymondhill.net", "uBlock Origin", "Blocks ads and trackers"],
  ["{446900e4-71c2-419f-a6a7-df9c091e268b}", "Bitwarden", "Fills in your passwords. Where you sign in: press ☰ (or F1) and choose Fill in your password"],
  ["sponsorBlocker@ajay.app", "SponsorBlock", "Skips sponsors inside YouTube videos"],
  ["{762f9885-5a13-4abd-9c77-433dcd38b8fd}", "Return YouTube Dislike", "Shows the dislikes on YouTube again"],
  ["NetflixPrime@Autoskip.io", "Streaming enhanced", "Skips intros and recaps by itself on Netflix, Disney+, Prime Video and more"],
  ["{0d7cafdd-501c-49ca-8ebb-e3341caaa55e}", "YouTube NonStop", "Answers \"Continue watching?\" for you"],
  ["gdpr@cavi.au.dk", "Consent-O-Matic", "Answers most questions about cookies for you"],
  ["{9a3104a2-02c2-464c-b069-82344e5ed4ec}", "YouTube No Translation", "Keeps titles and voices in their own language"],
  ["deArrow@ajay.app", "DeArrow", "Honest titles and pictures on YouTube"],
  ["addon@darkreader.org", "Dark Reader", "Makes every website dark"],
].map(([id, title, text]) => ({ id, title, text }));
const STORE = "https://addons.mozilla.org/firefox/extensions/";

const call = openclient.call;
/** Everything the screen depends on. Change it, then call draw(). */
const s = { busy: "", error: "", note: "", info: {}, mine: [], pinned: new Set(), extra: [], there: [], done: {}, server: "", form: { title: "", url: "" } };

async function work(text, job) {
  s.busy = text; s.error = ""; s.note = ""; draw();
  try { return await job(); } catch (e) { s.error = e.message; } finally { s.busy = ""; draw(); }
}
const read = async (path) => { try { return await call("fs.readText", { root: "user", path }); } catch { return null; } };
const write = (path, text) => call("fs.writeText", { root: "user", path, text });
const host = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };

/** "jelly.home:8096" -> "http://jelly.home:8096/". Your own server mostly has no https. */
function address(text, own = false) {
  text = text.trim();
  if (!text) throw new Error("Fill in the address first.");
  const local = own || /^(localhost|\d{1,3}(\.\d{1,3}){3}|[^/\s]+\.(local|lan|home))(:\d+)?(\/|$)/i.test(text);
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${local && !/\.[a-z]{2,}(\/|$)/i.test(text.replace(/\.(local|lan|home)(?=[:/]|$)/i, "")) ? "http" : "https"}://${text}`;
  let u; try { u = new URL(full); } catch { throw new Error(`"${text}" isn't an address of a website.`); }
  if (!/^https?:$/.test(u.protocol) || /\s/.test(text)) throw new Error(`"${text}" isn't an address of a website.`);
  return u.href;
}
/** What a tile gives to Firefox. "--kiosk" isn't in here, but in openclient-repo.json: twice in one command, and Firefox forgets the address. */
const options = (x) => [`${OURS}/open.html#${new URLSearchParams({ url: x.url, name: x.title })}`];
/** Firefox itself, with our start page. We name that page, because on a first start Firefox shows its own one otherwise. */
const BROWSER = [`${OURS}/start.html`];

// ------------------------------------------------------------------ getting Firefox ready

/** Files for single websites, that you or somebody else made. They go in the folder "OpenClient/sites". */
async function ownSites() {
  const out = [];
  for (const f of (await call("fs.list", { root: "user", path: "OpenClient/sites" }).catch(() => null)) ?? []) {
    if (f.dir || !/\.json$/i.test(f.name)) continue;
    try {
      const x = JSON.parse(await read(`OpenClient/sites/${f.name}`));
      if (!Array.isArray(x.match) || !x.match.length) throw new Error('"match" is missing');
      out.push(x);
    } catch (e) { s.error = `${f.name} has a mistake, so it isn't used: ${e.message}`; }
  }
  return out;
}

/**
 * Firefox keeps a list with a number for every extension, in prefs.js. We add ours, and leave the others alone: an extension
 * that gets another number doesn't start anymore, and has lost everything it kept, like where you're signed in.
 * That's why this can't be in SETTINGS: Firefox would then put back our list on every start.
 */
async function ourNumber() {
  const name = "extensions.webextensions.uuids", start = `user_pref("${name}", `, there = await call("fs.list", { root: "user", path: "profile" }).catch(() => null);
  const text = there?.some((f) => f.name === "prefs.js") ? await call("fs.readText", { root: "user", path: "profile/prefs.js" }) : "";
  const lines = text.split("\n"), at = lines.findIndex((l) => l.startsWith(start));
  let all = {};
  if (at >= 0) all = JSON.parse(JSON.parse(lines[at].slice(start.length, lines[at].lastIndexOf(")"))));
  if (all[ID] === UUID) return;
  const line = `${start}${JSON.stringify(JSON.stringify({ ...all, [ID]: UUID }))});`;
  if (at >= 0) lines[at] = line; else lines.splice(-1, 0, line);
  await write("profile/prefs.js", lines.join("\n"));
}

/** Puts the extension and the settings in Firefox's folder, if something changed. */
async function prepare() {
  if (!s.info.installed || s.info.running) return;
  const config = JSON.stringify({ extensions: s.extra, sites: [...(await ownSites()), ...SITES], mine: s.mine.map(({ title, url }) => ({ title, url })) });
  const settings = Object.entries(SETTINGS).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n") + "\n";
  const files = Object.entries(FILES).map(([name, text]) => ({ name, text }));
  const print = await fingerprint([config, settings, ...files.map((f) => f.name + f.text)].join("\n"));
  const there = await call("fs.list", { root: "user", path: "profile/extensions" }).catch(() => null);
  if ((await read("OpenClient/ready.txt")) === print && there?.some((f) => f.name === `${ID}.xpi`)) return;
  // Firefox only looks at an extension again if its number went up.
  const now = Date.now(), version = `1.${Math.floor(now / 86400000)}.${Math.floor(now / 1000) % 86400}`;
  const manifest = JSON.stringify({ ...JSON.parse(FILES["manifest.json"]), version }, null, 2);
  await call("fs.pack", { root: "user", path: `profile/extensions/${ID}.xpi`, files: [...files.filter((f) => f.name !== "manifest.json"), { name: "manifest.json", text: manifest }, { name: "config.json", text: config }] });
  // Firefox's own memory of its extensions. If it still knows the old one, Firefox can close itself on the next start.
  // It makes a new one by itself.
  await call("fs.rename", { root: "user", from: "profile/addonStartup.json.lz4", to: `profile/addonStartup-${now}.old` }).catch(() => {});
  // The same for what it remembers of each extension. It can still have an old number in there.
  await call("fs.rename", { root: "user", from: "profile/startupCache/webext.sc.lz4", to: `profile/startupCache/webext-${now}.old` }).catch(() => {});
  await ourNumber();
  await write("profile/user.js", settings);
  await write("OpenClient/ready.txt", print);
}
/** A short number for a long text (FNV-1a), to see if something changed. */
function fingerprint(text) {
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 0x01000193); b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b); }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}

// ------------------------------------------------------------------ your websites

async function load() {
  s.info = await call("system.info");
  const text = await read("OpenClient/websites.json");
  let list = []; try { list = JSON.parse(text ?? "[]"); } catch { throw new Error("The list with your websites is damaged. It's websites.json in the folder OpenClient, on the Folders tab."); }
  s.mine = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.id === "string" && typeof x.title === "string" && /^https?:\/\//.test(x.url ?? ""));
  await loadExtensions();
  s.pinned = new Set(s.mine.length ? await call("library.pins", { ids: s.mine.map((x) => x.id) }) : []);
  // Tiles from the first version of this module open in another way, so make them again once.
  if (s.pinned.size && (await read("OpenClient/tiles.txt")) !== TILES) {
    for (const x of s.mine) if (s.pinned.has(x.id)) await pin(x);
    await write("OpenClient/tiles.txt", TILES);
  }
  await sameTiles();
}

/**
 * Your choices are in OpenClient/extensions.json: { id, title, on, at }. That file is in your backup, so your other
 * computers get them too. Firefox adds or removes them when it starts (see "settle" in extension/api/api.js), and writes
 * down which choices it did. After that, Firefox's own list tells what's really there.
 */
async function loadExtensions() {
  const json = async (path, empty) => { try { return JSON.parse(await read(path)) ?? empty; } catch { return empty; } };
  const extra = await json("OpenClient/extensions.json", []);
  s.extra = (Array.isArray(extra) ? extra : []).filter((x) => x && typeof x.id === "string" && typeof x.title === "string" && typeof x.at === "number");
  s.done = await json("profile/openclient-extensions.json", {});
  s.there = ((await json("profile/extensions.json", {})).addons ?? []).filter((a) => a.type === "extension" && a.location === "app-profile" && a.id !== ID).map((a) => ({ id: a.id, title: a.defaultLocale?.name ?? a.id, text: a.defaultLocale?.description ?? "", on: a.active && !a.userDisabled }));
  // Added on Mozilla's website? Then your other computers get it too.
  const fresh = s.there.filter((a) => a.on && !s.extra.some((x) => x.id === a.id));
  if (fresh.length) { s.extra.push(...fresh.map((a) => ({ id: a.id, title: a.title, on: true, at: Date.now() }))); await saveExtensions(); }
}
const saveExtensions = () => write("OpenClient/extensions.json", JSON.stringify(s.extra, null, 2));
function extensionRows() {
  const others = [...s.there, ...s.extra.filter((x) => x.on)].filter((x, i, all) => !EXTENSIONS.some((e) => e.id === x.id) && all.findIndex((y) => y.id === x.id) === i);
  return [...EXTENSIONS, ...others.map((x) => ({ id: x.id, title: x.title, text: x.text?.slice(0, 120) || "Your own choice" }))].map((x) => {
    const choice = s.extra.find((c) => c.id === x.id), waits = choice && s.done[x.id] !== choice.at, there = !!s.there.find((a) => a.id === x.id)?.on;
    const on = waits ? choice.on : there;
    return { ...x, on, note: waits && on !== there ? (on ? "Firefox adds it when you open it" : "Firefox removes it when you open it") : "" };
  });
}
async function choose(id, on) {
  const { title } = extensionRows().find((x) => x.id === id);
  s.extra = [...s.extra.filter((x) => x.id !== id), { id, title, on, at: Date.now() }];
  await saveExtensions();
  await prepare();
  if (s.info.running) s.note = "Firefox is still open. Close it and open it again to finish this.";
}

const TILES = "2";
/**
 * Your tiles are the same on all your computers: `tile` in websites.json goes along with your backup. here.json stays on this
 * computer, and tells which tiles it already did. So a tile that you remove here in another way counts too.
 */
async function sameTiles() {
  if (!s.info.installed) return;
  let here = {}; try { here = JSON.parse(await read("OpenClient/here.json")) ?? {}; } catch { /* the first time */ }
  const before = JSON.stringify([s.mine, here]);
  for (const x of s.mine) {
    const on = s.pinned.has(x.id);
    if (typeof x.tile !== "boolean") x.tile = on;
    else if (here[x.id] !== x.tile && on !== x.tile) { if (x.tile) { await pin(x); s.pinned.add(x.id); } else { await call("library.unpin", { id: x.id }).catch(() => {}); s.pinned.delete(x.id); } }
    else if (on !== x.tile) x.tile = on;
    here[x.id] = x.tile;
  }
  // Removed on another computer.
  for (const id of Object.keys(here)) if (!s.mine.some((x) => x.id === id)) { if (here[id]) await call("library.unpin", { id }).catch(() => {}); delete here[id]; }
  if (JSON.stringify([s.mine, here]) === before) return;
  await save();
  await write("OpenClient/here.json", JSON.stringify(here));
}
const save = () => write("OpenClient/websites.json", JSON.stringify(s.mine, null, 2));
const pin = (x) => call("library.pin", { id: x.id, title: x.title, subtitle: host(x.url), args: options(x), artwork: x.title });

async function add(title, url, id) {
  title = title.trim().slice(0, 60) || host(url);
  id ??= title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "site";
  if (s.mine.some((x) => x.url === url)) throw new Error("You already have this website.");
  for (let i = 2, base = id; s.mine.some((x) => x.id === id); i++) id = `${base}-${i}`;
  const x = { id, title, url };
  s.mine.push(x);
  await save();
  await pin(x);
  s.pinned.add(id);
  await sameTiles();
  await prepare();
  s.note = `${title} is on your main page now.`;
}

// ------------------------------------------------------------------ the screen

const HELP = [
  ["On every website", "D-pad: choose something. Left stick: move the cursor. Right stick: scroll. A: choose. X: info. B: back, or close a window in the page. Y: type an address, or search on a tile's website. LB and RB: other tab. ☰: menu."],
  ["While you watch", "A: play and pause. Left and right: 10 seconds back or forward. Up or down: the buttons of the player. X: title and time. Y: skip the intro, when the website offers that. B: back."],
  ["Typing", "Choose a text box, and a keyboard shows. X: backspace. Y: space. LT: capitals. ⧉ (View, left of the middle): paste. RT: Bitwarden, if you have it. ☰: done."],
  ["Back to OpenClient", "Hold B for a second."],
  ["Mouse and keyboard", "Arrows: choose something. Enter or Space: A. Esc: B. Hold Esc for a second: back to OpenClient. F1: menu. F6: info. F7: address or search. In a text box your keyboard just types, and Esc leaves the box. Move the mouse to see the bar with these keys. You can click it too."],
];

function draw() {
  const top = [
    ...(s.busy ? [{ type: "text", text: s.busy }] : []), ...(s.error ? [{ type: "text", text: s.error }] : []), ...(s.note ? [{ type: "text", text: s.note }] : []),
    ...(s.info.installed === false ? [{ type: "text", text: "First install Firefox. This is a copy of its own, so your normal Firefox stays the way it is." }, { type: "button", id: "install", label: "Install Firefox", main: true }] : []),
  ];
  const has = (x) => s.mine.some((m) => m.id === x.id);
  openclient.render({
    badge: s.mine.length ? `${s.mine.length} website${s.mine.length > 1 ? "s" : ""}` : "",
    tabs: [
      { id: "sites", title: "Websites", blocks: [
        ...top,
        { type: "text", text: s.mine.length ? "Each one opens on the whole screen, without an address bar. You sign in once on every computer." : "Nothing here yet. Add websites on the next tab." },
        { type: "list", id: "mine", items: s.mine.map((x) => ({ id: x.id, title: x.title, subtitle: host(x.url), action: "Open", on: s.pinned.has(x.id), onLabel: "On the main page", more: [{ id: "remove", label: "Remove", confirm: `Remove ${x.title}? You stay signed in on the website itself.` }] })) },
      ] },
      { id: "add", title: "Add", blocks: [
        ...top,
        { type: "heading", text: "Streaming" },
        { type: "list", id: "ideas", items: IDEAS.filter((x) => x.url).map((x) => ({ id: x.id, title: x.title, subtitle: has(x) ? "You have this one" : host(x.url), action: has(x) ? "" : "Add" })) },
        { type: "heading", text: "Your own Jellyfin server" },
        { type: "input", id: "server", label: "Address, like 192.168.1.20:8096", value: s.server },
        { type: "button", id: "jellyfin", label: "Add Jellyfin" },
        { type: "heading", text: "Another website" },
        { type: "input", id: "url", label: "Address", value: s.form.url },
        { type: "input", id: "title", label: "Name", value: s.form.title },
        { type: "button", id: "own", label: "Add website" },
      ] },
      { id: "extensions", title: "Extensions", blocks: [
        ...top,
        { type: "text", text: "They come from Mozilla's own store, and Firefox keeps them up to date. With a backup, your other computers get the same ones, and most of their settings and your bookmarks too. Where you're signed in stays on each computer, because a copy of that would be as good as your password." },
        { type: "list", id: "extensions", items: extensionRows().map((x) => ({ id: x.id, title: x.title, subtitle: x.note || x.text, on: x.on, onLabel: "In Firefox" })) },
        { type: "text", text: "To open the window of an extension, press ☰ in Firefox (F1 on a keyboard) and choose Extensions." },
        { type: "button", id: "store", label: "Find more on addons.mozilla.org" },
      ] },
      { id: "help", title: "Buttons", blocks: HELP.flatMap(([h, t]) => [{ type: "heading", text: h }, { type: "text", text: t }]) },
    ],
  });
}

openclient.on("action", ({ id, item, value, action }) => {
  const mine = s.mine.find((x) => x.id === item);
  switch (id) {
    case "install": return work("", () => call("ui.install"));
    // The Launch button of OpenClient, see "launch" in openclient-repo.json.
    case "play": return work("Opening Firefox...", async () => { await load(); await prepare(); await call("process.launch", { args: BROWSER }); });
    case "mine":
      if (action === "remove") return work("", async () => { await call("library.unpin", { id: item }).catch(() => {}); s.mine = s.mine.filter((x) => x.id !== item); s.pinned.delete(item); await save(); await sameTiles(); await prepare(); });
      if (typeof value === "boolean") return work("", async () => { if (value) await pin(mine); else await call("library.unpin", { id: item }); value ? s.pinned.add(item) : s.pinned.delete(item); await sameTiles(); });
      return work(`Opening ${mine.title}...`, async () => { await prepare(); await call("process.launch", { args: options(mine), title: mine.title, artwork: mine.title }); });
    case "extensions": return typeof value === "boolean" ? work("", () => choose(item, value)) : undefined;
    // A link in OpenClient, see "links" in openclient-repo.json.
    case "link": return work("Opening Firefox...", async () => { const url = address(String(value)); await prepare(); await call("process.launch", { args: [url], title: "Firefox" }); });
    case "store": return work("Opening Firefox...", async () => { await prepare(); await call("process.launch", { args: [STORE], title: "Firefox" }); });
    case "ideas": { const x = IDEAS.find((i) => i.id === item); return work("", () => add(x.title, x.url, x.id)); }
    case "server": s.server = value; return draw();
    case "url": case "title": s.form[id] = value; return draw();
    case "jellyfin": return work("", async () => { await add("Jellyfin", address(s.server, true), "jellyfin"); s.server = ""; });
    case "own": return work("", async () => { await add(s.form.title, address(s.form.url)); s.form = { title: "", url: "" }; });
  }
});
const refresh = () => work("", async () => { await load(); await prepare(); });
openclient.on("refresh", refresh);
