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
  "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
  // The controller also works on Mozilla's own websites.
  "extensions.webextensions.restrictedDomains": "",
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

const call = openclient.call;
/** Everything the screen depends on. Change it, then call draw(). */
const s = { busy: "", error: "", note: "", info: {}, mine: [], pinned: new Set(), server: "", form: { title: "", url: "" } };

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

/** Puts the extension and the settings in Firefox's folder, if something changed. */
async function prepare() {
  if (!s.info.installed || s.info.running) return;
  const config = JSON.stringify({ sites: [...(await ownSites()), ...SITES], mine: s.mine.map(({ title, url }) => ({ title, url })) });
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
  s.pinned = new Set(s.mine.length ? await call("library.pins", { ids: s.mine.map((x) => x.id) }) : []);
  // Tiles from the first version of this module open in another way, so make them again once.
  if (s.pinned.size && (await read("OpenClient/tiles.txt")) !== TILES) {
    for (const x of s.mine) if (s.pinned.has(x.id)) await pin(x);
    await write("OpenClient/tiles.txt", TILES);
  }
}
const TILES = "2";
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
  await prepare();
  s.note = `${title} is on your main page now.`;
}

// ------------------------------------------------------------------ the screen

const HELP = [
  ["On every website", "D-pad: choose something. Left stick: move the cursor. Right stick: scroll. A: choose. X: info. B: back, or close a window in the page. Y: type an address, or search on a tile's website. LB and RB: other tab. ☰: menu."],
  ["While you watch", "A: play and pause. Left and right: 10 seconds back or forward. Up or down: the buttons of the player. X: title and time. Y: skip the intro, when the website offers that. B: back."],
  ["Typing", "Choose a text box, and a keyboard shows. X: backspace. Y: space. LT: capitals. ☰: done."],
  ["Back to OpenClient", "Hold B for a second."],
  ["Mouse and keyboard", "Use one of those, and everything from the controller disappears until you press a button on it again."],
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
      if (action === "remove") return work("", async () => { await call("library.unpin", { id: item }).catch(() => {}); s.mine = s.mine.filter((x) => x.id !== item); await save(); await prepare(); });
      if (typeof value === "boolean") return work("", async () => { if (value) await pin(mine); else await call("library.unpin", { id: item }); value ? s.pinned.add(item) : s.pinned.delete(item); });
      return work(`Opening ${mine.title}...`, async () => { await prepare(); await call("process.launch", { args: options(mine), title: mine.title, artwork: mine.title }); });
    case "ideas": { const x = IDEAS.find((i) => i.id === item); return work("", () => add(x.title, x.url, x.id)); }
    case "server": s.server = value; return draw();
    case "url": case "title": s.form[id] = value; return draw();
    case "jellyfin": return work("", async () => { await add("Jellyfin", address(s.server, true), "jellyfin"); s.server = ""; });
    case "own": return work("", async () => { await add(s.form.title, address(s.form.url)); s.form = { title: "", url: "" }; });
  }
});
const refresh = () => work("", async () => { await load(); await prepare(); });
openclient.on("refresh", refresh);
