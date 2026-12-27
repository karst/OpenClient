"use strict";
// The part that is always there. The scripts in the page (page.js, pad.js) ask it for what a page itself can't do:
// real clicks, other tabs, and closing Firefox.

const HOME = browser.runtime.getURL("start.html"), OPEN = browser.runtime.getURL("open.html"), WRONG = browser.runtime.getURL("wrong.html");
const real = browser.pad ?? null; // see api/api.js
/** Tabs that we opened ourselves, so B may close them. And: a new extension often opens a page about itself, which we close. */
const ours = new Set(), yours = new Set(); let adding = 0;
const say = async (text) => { for (const t of await browser.tabs.query({ active: true })) browser.tabs.sendMessage(t.id, { ask: "say", text }, { frameId: 0 }).catch(() => {}); };
async function add(job) {
  for (const t of await browser.tabs.query({})) yours.add(t.id);
  adding = Infinity; try { return await job(); } finally { adding = Date.now() + 8000; }
}
/** Opened from a tile with one website? Then { home, name }. */
let locked = null, iconDone = false;
const was = new Map(), opened = Date.now();

const config = fetch(browser.runtime.getURL("config.json")).then((r) => r.json()).catch(() => ({ sites: [], mine: [] }));

/** "*.netflix.com" also counts for netflix.com itself. */
const fits = (host, pattern) => (pattern.startsWith("*.") ? host === pattern.slice(2) || host.endsWith(pattern.slice(1)) : host === pattern);
async function siteFor(url) {
  let u; try { u = new URL(url); } catch { return null; }
  return (await config).sites.find((s) => (s.match ?? []).some((m) => fits(u.hostname, m) || fits(u.host, m))) ?? null;
}

/** What you typed: an address, or something to search for? */
function address(text) {
  text = text.trim();
  if (/^(https?|file|moz-extension):/i.test(text)) return text;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|[^\s/]+\.local)(:\d+)?(\/\S*)?$/i.test(text)) return `http://${text}`; // something in your own network
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(text)) return `https://${text}`;
  return null;
}

const jobs = {
  async hello(_, from) { return { locked, site: await siteFor(from.url ?? from.tab?.url ?? ""), real: !!real, home: HOME, frame: from.frameId }; },
  async lock({ home, name }) { locked = { home, name }; try { await real?.lock(); } catch (e) { console.error(e); } },
  /** From one frame of a page to another one. */
  tell: ({ frame, message }, from) => browser.tabs.sendMessage(from.tab.id, message, { frameId: frame }),
  mouse: ({ kind, x, y }) => real.mouse(kind, x, y),
  wheel: ({ x, y, dx, dy }) => real.wheel(x, y, dx, dy),
  // The scripts in the page also listen to a real keyboard. This one is for the website, so tell them first.
  async key({ key }, from) { await browser.tabs.sendMessage(from.tab.id, { ask: "fake", key }).catch(() => {}); await real.key(key); },
  all: ({ message }, from) => { browser.tabs.sendMessage(from.tab.id, message).catch(() => {}); },
  /** Only for a tile, and only from its own website. Not from a page to sign in somewhere else, for example. */
  async icon({ urls }, from) {
    if (!locked || iconDone || !real?.icon) return;
    if (!sameSite(from.url, locked.home)) return;
    iconDone = await real.icon(urls.filter((u) => /^https?:/.test(u)).slice(0, 6), new URL(locked.home).hostname);
  },
  /** A page that refused to open inside a frame, see "refused" in pad.js. Only of the same website. */
  async refused(_, from) { const url = await real?.refused?.(); return url && sameSite(from.tab.url, url) ? url : null; },
  open: ({ url }, from) => (sameSite(from.tab.url, url) ? browser.tabs.update(from.tab.id, { url }).then(() => true) : false),
  paste: () => real?.paste(),
  copied: () => real?.copied() ?? "",
  focus: () => real?.focus(Date.now() - opened < 10000),
  async quit() {
    await Promise.race([share(), new Promise((ok) => setTimeout(ok, 1500))]);
    if (real) return real.quit();
    for (const w of await browser.windows.getAll()) await browser.windows.remove(w.id);
  },
  async go({ text }, from) {
    if (locked) return;
    const url = address(text);
    if (url) await browser.tabs.update(from.tab.id, { url }); else if (text.trim()) await browser.search.query({ text: text.trim(), tabId: from.tab.id });
  },
  home: (_, from) => browser.tabs.update(from.tab.id, { url: locked?.home ?? HOME }),
  reload: (_, from) => browser.tabs.reload(from.tab.id),
  async zoom({ by }, from) {
    const now = await browser.tabs.getZoom(from.tab.id), next = by ? Math.min(3, Math.max(0.5, Math.round((now + by) * 10) / 10)) : 1;
    await browser.tabs.setZoom(from.tab.id, next);
    return next;
  },
  async tab({ step, id, close, fresh }, from) {
    const all = await browser.tabs.query({ windowId: from.tab.windowId });
    if (fresh && !locked) return void (await browser.tabs.create({}));
    if (close) { if (all.length === 1) await jobs.home({}, from); else await browser.tabs.remove(from.tab.id); return; }
    const at = all.findIndex((t) => t.id === from.tab.id), next = id ? all.find((t) => t.id === id) : all[(at + step + all.length) % all.length];
    if (next && next.id !== from.tab.id) await browser.tabs.update(next.id, { active: true });
  },
  /** Where you were on a page, so you're back at the same tile after a video. */
  async remember({ url, link }, from) { if (link) was.set(`${from.tab.id} ${url}`, link); },
  recall: async ({ url }, from) => was.get(`${from.tab.id} ${url}`) ?? null,
  /** Can this tab close, because a page opened it? Like a window to sign in. */
  child: async (_, from) => (ours.has(from.tab.id) || from.tab.openerTabId !== undefined) && (await browser.tabs.query({ windowId: from.tab.windowId })).length > 1,
  async places(_, from) {
    const tabs = (await browser.tabs.query({ windowId: from.tab.windowId })).map((t) => ({ id: t.id, title: t.title || t.url, here: t.id === from.tab.id }));
    const marks = locked ? [] : (await browser.bookmarks.search({})).filter((b) => /^https?:/.test(b.url ?? "")).slice(0, 60).map((b) => ({ id: b.id, title: b.title || b.url, url: b.url }));
    return { tabs, marks, mine: locked ? [] : (await config).mine };
  },
  /** The button "Add to Firefox" of Mozilla's store. Firefox would ask it in a small window that we can't show. */
  async extend({ url }, from) {
    if (new URL(from.url).host !== "addons.mozilla.org") return null;
    try { return { name: await add(() => real.install(url)) }; } catch (e) { return { error: e.message }; }
  },
  windows: () => real?.windows() ?? [],
  async show({ url }, from) {
    if (!(await real.show(url))) return;
    for (const t of await browser.tabs.query({ active: true, windowId: from.tab.windowId })) ours.add(t.id);
  },
  async mark(_, from) {
    const old = await browser.bookmarks.search({ url: from.tab.url });
    if (old.length) { for (const b of old) await browser.bookmarks.remove(b.id); return false; }
    await browser.bookmarks.create({ title: from.tab.title, url: from.tab.url });
    return true;
  },
};


/** Brings your bookmarks and settings together with those of your other computers. See share.js. */
let shared = null, sharing = null;
const young = new Map(); // extensions that were just added write their first settings, so wait for that
const share = () => (sharing ??= share_().catch((e) => console.error("OpenClient:", e)).finally(() => { sharing = null; }));
async function share_() {
  if (!real?.readShared) return;
  const first = !shared;
  if (first) shared = await real.readShared();
  shared.mine ??= { id: crypto.randomUUID(), known: [], items: {} };
  const settings = await real.settings();
  for (const id of Object.keys(settings)) if (!shared.mine.known.includes(id)) { if (!young.has(id)) young.set(id, Date.now()); if (Date.now() - young.get(id) < 20000) delete settings[id]; }
  const marks = (await browser.bookmarks.search({})).filter((b) => b.url);
  const before = JSON.stringify(shared.mine);
  const { mine, todo } = OCShare.merge(shared.mine, shared.others, OCShare.collect(marks, settings), ["marks", ...Object.keys(settings)], Date.now());
  for (const { key, value } of todo) {
    if (key.startsWith("mark ")) {
      const url = key.slice(5), old = marks.filter((b) => b.url === url);
      if (value === null) for (const b of old) await browser.bookmarks.remove(b.id);
      else if (old.length) await browser.bookmarks.update(old[0].id, { title: String(value.title ?? "") });
      else await browser.bookmarks.create({ url, title: String(value.title ?? url) });
    } else { const [, id, ...name] = key.split(" "); await real.setSetting(id, name.join(" "), value); }
  }
  shared.mine = { id: shared.mine.id, ...mine };
  if (first || JSON.stringify(shared.mine) !== before) await real.writeShared(shared.mine);
}

browser.runtime.onMessage.addListener((m, from) => {
  const job = Object.hasOwn(jobs, m?.job) ? jobs[m.job] : null;
  // open.html is the only page that may choose the website of a tile.
  if (!job || (m.job === "lock" && !from.url?.startsWith(OPEN))) return undefined;
  return Promise.resolve(job(m, from));
});

// Firefox's own error page doesn't listen to a controller, so show ours. "Stopped" isn't an error: you just went on.
browser.webNavigation.onErrorOccurred.addListener(async ({ tabId, frameId, url, error }) => {
  if (frameId !== 0 || !/^https?:/.test(url) || /2152398850|aborted/i.test(error ?? "")) return;
  await new Promise((ok) => setTimeout(ok, 400));
  const here = await browser.tabs.sendMessage(tabId, { ask: "there" }, { frameId: 0 }).catch(() => null);
  if (!here) browser.tabs.update(tabId, { url: `${WRONG}?u=${encodeURIComponent(url)}`, loadReplace: true });
});

/** "www.crunchyroll.com" and "sso.crunchyroll.com" belong together. */
const base = (u) => { const h = new URL(u).hostname; return /^[\d.]+$/.test(h) ? h : h.split(".").slice(-2).join("."); };
const sameSite = (a, b) => { try { return base(a) === base(b); } catch { return false; } };

// In a tile with one website there are no new empty tabs. Windows that the website itself opens, like to sign in, are fine.
browser.tabs.onCreated.addListener((t) => { if (locked && t.openerTabId === undefined && /^(about:(newtab|home|privatebrowsing)|moz-extension:.*start\.html)/.test(t.url ?? "")) browser.tabs.remove(t.id); });
browser.tabs.onUpdated.addListener((id, change) => { if (locked && (/^about:(?!blank|reader)/.test(change.url ?? "") || change.url === HOME)) browser.tabs.update(id, { url: locked.home }); }, { properties: ["url"] });
browser.tabs.onCreated.addListener((t) => {
  if (Date.now() >= adding || yours.has(t.id) || t.openerTabId !== undefined) return;
  setTimeout(async () => {
    const now = await browser.tabs.get(t.id).catch(() => null);
    // Never your last tab, because Firefox closes with it. And a new tab that you opened yourself shows our start page.
    if (!now || ours.has(t.id) || now.url.startsWith(browser.runtime.getURL("")) || (await browser.tabs.query({ windowId: now.windowId })).length < 2) return;
    browser.tabs.remove(t.id).catch(() => {});
  }, 400);
});
config.then(async ({ extensions }) => {
  if (!real?.settle) return;
  const list = await real.waiting(extensions ?? []);
  if (!list.length) return;
  // First let Firefox open its own first tab, so that one is never mixed up with a page of a new extension.
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  for (let i = 0; i < 60 && !(await browser.tabs.query({ status: "complete" })).length; i++) await sleep(250);
  await sleep(1500);
  if (list.some((x) => x.on)) say(`Adding ${list.filter((x) => x.on).map((x) => x.title).join(", ")}...`);
  const { added, failed } = await add(() => real.settle(list));
  if (added.length) say(`Added: ${added.join(", ")}`);
  if (failed.length) say(`Couldn't add ${failed.join(", ")}. OpenClient tries again the next time.`);
}).catch(console.error);
setTimeout(share, 3000);
setInterval(share, 10000);
for (const e of ["onCreated", "onRemoved", "onChanged"]) browser.bookmarks[e].addListener(() => setTimeout(share, 800));
