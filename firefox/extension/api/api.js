/* global ExtensionAPI, Services, Cc, Ci, ChromeUtils */
"use strict";
// Extensions can normally only send pretend clicks, and websites may ignore those, for example for full screen.
// This small part runs inside Firefox itself, so its clicks and keys count as real ones. Only extension/background.js can
// reach it; a website can't.
//
// Places on the screen come in real pixels, counted from the corner of the screen. That way it doesn't matter
// how far you zoomed in, or in which frame of the page something is.

const KEYS = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, " ": 32, f: 70, k: 75 };
const CODES = { " ": "Space", f: "KeyF", k: "KeyK" };

const STORE = "https://addons.mozilla.org/firefox/downloads/";
/** Which choices from OpenClient are done already: { id: number }. OpenClient reads this file too. */
const SHARED = () => PathUtils.join(PathUtils.parent(PathUtils.profileDir), "OpenClient", "shared");
const DONE = () => PathUtils.join(PathUtils.profileDir, "openclient-extensions.json");

const loaded = {};
/** Runs one of our files with the rights of Firefox itself. */
async function load(extension, file, name) {
  loaded.box ??= new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxName: "OpenClient" });
  (await ChromeUtils.compileScript(extension.baseURI.resolve(file))).executeInGlobal(loaded.box);
  return Cu.evalInSandbox(name, loaded.box);
}

/** OpenClient waits for one file, and you start its download here. Then OpenClient goes on with it, and Firefox can close.
 *  See handover.rs in OpenClient. Every other download stays a normal one. */
async function handOver() {
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const at = (name) => PathUtils.join(PathUtils.parent(PathUtils.profileDir), "OpenClient", name);
  let busy = false;
  const others = new WeakSet(); // a download that we looked at already, and that isn't the one
  const look = async (d) => {
    // Something has to come in first. Then we know that the site really gives the file.
    if (busy || others.has(d) || !d.currentBytes || d.succeeded || d.stopped) return;
    const ask = await IOUtils.readJSON(at("download.json")).catch(() => null), url = d.source.url;
    if (busy || !ask?.start || !ask.key || Date.now() - ask.at > 3 * 3600e3 || !url.startsWith(ask.start) || !url.includes(`/${ask.key}/`)) { others.add(d); return; }
    busy = true;
    const total = d.hasProgress || d.totalBytes ? d.totalBytes : 0, file = d.target.path;
    await d.finalize(true); // stops it, and removes what's there already
    await (await Downloads.getList(Downloads.ALL)).remove(d);
    if (!d.succeeded) await IOUtils.remove(file, { ignoreAbsent: true });
    await IOUtils.writeJSON(at("download-found.json"), { url, total, at: ask.at }, { tmpPath: at("download-found.json.tmp") });
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  };
  const safe = (d) => void look(d).catch((e) => { busy = false; Cu.reportError(e); });
  await (await Downloads.getList(Downloads.ALL)).addView({ onDownloadAdded: safe, onDownloadChanged: safe });
}

this.pad = class extends ExtensionAPI {
  onStartup() {
    const { extension } = this;
    handOver().catch(Cu.reportError);
    // Firefox keeps extensions away from Mozilla's own websites, because its store can add and remove extensions. That
    // stays so for the others, but ours has to listen to your controller there. This right is only for our extension.
    const hosts = Services.prefs.getStringPref("extensions.webextensions.restrictedDomains", "").split(",").filter(Boolean);
    if (hosts.length) (async () => {
      await extension.emit("add-permissions", { permissions: ["mozillaAddons"], data_collection: [], origins: [] });
      const { js, all_frames: allFrames, run_at: runAt } = extension.manifest.content_scripts[0];
      const options = { matches: hosts.map((h) => `*://${h}/*`), allFrames, runAt, jsPaths: js.map((f) => extension.baseURI.resolve(f)), cssPaths: [] };
      extension.registeredContentScripts.set("openclient-mozilla", options);
      extension.updateContentScripts();
      await extension.broadcast("Extension:RegisterContentScripts", { id: extension.id, scripts: [{ scriptId: "openclient-mozilla", options }] });
    })().catch(Cu.reportError);
    // Around pages where our scripts may not come at all, like the window of a password manager. See window.js.
    (async () => {
      for (const [file, name] of [["keyboard.js", "OCKeyboard"], ["style.js", "OCStyle"], ["buttons.js", "OCButtons"]]) await load(extension, file, name);
      const around = await load(extension, "api/window.js", "OCWindow");
      const start = (w) => { if (w.gBrowser && !w.openclientPad) w.openclientPad = around(w, `moz-extension://${extension.uuid}/`, { Cc, Ci, Services, ExtensionParent: ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent }); };
      const watch = (w) => (w.document.readyState === "complete" ? start(w) : w.addEventListener("load", () => start(w), { once: true }));
      for (const w of Services.wm.getEnumerator("navigator:browser")) watch(w);
      Services.ww.registerNotification(this.seen = (w, what) => { if (what === "domwindowopened") watch(w); });
    })().catch(Cu.reportError);
  }
  onShutdown() { if (this.seen) Services.ww.unregisterNotification(this.seen); }
  getAPI(context) {
    const { extension } = context;
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const others = async () => (await AddonManager.getAddonsByTypes(["extension"])).filter((a) => a.isActive && !a.hidden && !a.isBuiltin && !a.isSystem && a.id !== extension.id);
    /** Adds one extension. Only from Mozilla's own store, and only if Mozilla signed it. `id`: it has to be this one. */
    const install = async (url, id) => {
      if (!url.startsWith(STORE)) throw new Error("This isn't Mozilla's store.");
      const job = await AddonManager.getInstallForURL(url, { telemetryInfo: { source: "openclient" } });
      job.promptHandler = async ({ addon }) => {
        if (addon.type !== "extension" || addon.signedState < AddonManager.SIGNEDSTATE_SIGNED || (id && addon.id !== id)) throw new Error("This isn't the extension that you chose.");
      };
      await job.install();
      const addon = await AddonManager.getAddonByID(job.addon.id);
      return addon.name;
    };
    const top = () => Services.wm.getMostRecentWindow("navigator:browser");
    const spot = (w, x, y) => [x / w.devicePixelRatio - w.mozInnerScreenX, y / w.devicePixelRatio - w.mozInnerScreenY];
    const mouse = (w, type, x, y) => {
      const down = type !== "mousemove";
      // "isAsyncEnabled" sends it the way a real mouse goes. Without it, a frame of another website never gets it.
      w.synthesizeMouseEvent(type, x, y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: down ? 1 : 0, inputSource: 1 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: true });
    };
    return {
      pad: {
        async mouse(type, sx, sy) {
          const w = top(), [x, y] = spot(w, sx, sy);
          mouse(w, "mousemove", x, y);
          if (type === "click") { mouse(w, "mousedown", x, y); mouse(w, "mouseup", x, y); }
        },
        async wheel(sx, sy, dx, dy) {
          const w = top(), [x, y] = spot(w, sx, sy);
          w.windowUtils.sendWheelEvent(x, y, dx, dy, 0, 0 /* pixels */, 0, 0, 0, 0);
        },
        async key(key) {
          if (!(key in KEYS)) throw new Error(`Unknown key ${key}`);
          const w = top();
          w.gBrowser.selectedBrowser.focus();
          const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
          if (!tip.beginInputTransactionForTests(w)) return;
          const e = new w.KeyboardEvent("", { key, code: CODES[key] ?? key, keyCode: KEYS[key] });
          const kind = key.length > 1 ? tip.KEY_NON_PRINTABLE_KEY : 0; // Enter isn't a letter
          tip.keydown(e, kind);
          tip.keyup(e, kind);
        },
        /** The page listens, and not the address bar, that you can't even see. Firefox gives that one the focus on our start page.
         *  `first`: Firefox just opened, so its window may ask Windows for the focus too. */
        async focus(first) {
          const w = top(), f = Services.focus;
          if (first && f.activeWindow !== w) w.focus();
          const at = f.focusedElement;
          // Something else than the address bar, like the bar to search in a page? Then you chose that yourself.
          if (f.focusedWindow?.top === w && at && !at.closest?.("#navigator-toolbox")) return;
          if (first || f.activeWindow === w) w.gBrowser.selectedBrowser.focus();
        },
        /** For a tile with one website: no address bar, also not with a shortcut on a keyboard. */
        async lock() {
          const d = top().document;
          d.getElementById("navigator-toolbox")?.style.setProperty("visibility", "collapse", "important");
          for (const id of ["Browser:OpenLocation", "cmd_newNavigatorTab", "cmd_newNavigatorTabNoEvent", "cmd_newNavigator", "Browser:OpenFile", "Tools:PrivateBrowsing", "Tools:Search", "Browser:ShowAllBookmarks", "Browser:ShowAllHistory", "Tools:Addons"]) d.getElementById(id)?.setAttribute("disabled", "true");
          for (const id of ["focusURLBar", "focusURLBar2", "key_search", "key_search2"]) d.getElementById(id)?.remove();
        },
        /** What you switched on or off in OpenClient. Every choice is done once, so you can still change your mind in Firefox. */
        async waiting(list) {
          const done = await IOUtils.readJSON(DONE()).catch(() => ({}));
          return list.filter((x) => done[x.id] !== x.at && x.id !== extension.id);
        },
        async settle(list) {
          const done = await IOUtils.readJSON(DONE()).catch(() => ({})), out = { added: [], failed: [] };
          for (const { id, title, on, at } of list) {
            try {
              const old = await AddonManager.getAddonByID(id);
              if (!on) await old?.uninstall();
              else if (old) { if (old.userDisabled) await old.enable(); }
              else out.added.push(await install(`${STORE}latest/${encodeURIComponent(id)}/latest.xpi`, id));
              done[id] = at;
              await IOUtils.writeJSON(DONE(), done);
            } catch (e) { Cu.reportError(e); out.failed.push(title); }
          }
          return out;
        },
        /** From the store's own website, after you said yes. */
        install: (url) => install(url),
        /** Your extensions that have a window of their own. */
        async windows() {
          return (await others()).map((a) => {
            const p = WebExtensionPolicy.getByID(a.id), m = p?.extension?.manifest, at = p?.extension?.baseURL;
            const popup = (m?.action ?? m?.browser_action)?.default_popup || m?.page_action?.default_popup, page = popup || a.optionsURL;
            return { id: a.id, title: a.name, popup: !!popup, url: page && at ? Services.io.newURI(page, null, Services.io.newURI(at)).spec : "" };
          }).filter((x) => x.url).sort((a, b) => a.title.localeCompare(b.title));
        },
        /** Opens such a window over the website. Only a page with settings gets a tab. True = it's a tab. */
        async show(url) {
          const x = (await this.windows()).find((y) => y.url === url), w = top();
          if (!x) throw new Error("This extension isn't there.");
          if (x.popup && w.openclientPad?.open) { w.openclientPad.open(WebExtensionPolicy.getByID(x.id).extension, url); return false; }
          w.gBrowser.selectedTab = w.gBrowser.addTrustedTab(url);
          return true;
        },
        /** Windows: a tile gets the icon of its website in the taskbar, and a place of its own there. Firefox does the same for a
         *  website that you add to the taskbar (TaskbarTabs.sys.mjs). False = try the next time. */
        async icon(urls, site) {
          if (Services.appinfo.OS !== "WINNT") return true;
          const w = top();
          for (const url of [...urls, w.gBrowser.getIcon()].filter(Boolean)) {
            try {
              // The page's own process opens the picture, because it comes from a website.
              const uri = Services.io.newURI(`moz-remote-image://?${new w.URLSearchParams({ url, width: 256, height: 256, stretch: true, contentParentId: w.gBrowser.selectedBrowser.browsingContext.currentWindowContext.contentParentId })}`);
              const picture = await ChromeUtils.fetchDecodedImage(uri, Services.io.newChannelFromURI(uri, null, Services.scriptSecurityManager.getSystemPrincipal(), null, Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL, Ci.nsIContentPolicy.TYPE_IMAGE));
              if (!picture) continue;
              Cc["@mozilla.org/windows-ui-utils;1"].getService(Ci.nsIWindowsUIUtils).setWindowIcon(w, picture, picture);
              Cc["@mozilla.org/windows-taskbar;1"].getService(Ci.nsIWinTaskbar).setGroupIdForWindow(w, `OpenClient.Firefox.${site}`.replace(/[^\w.-]/g, "").slice(0, 120));
              return true;
            } catch (e) { Cu.reportError(e); }
          }
          return false;
        },
        /** The address of a page that refused to open inside a frame of this tab. */
        async refused() {
          const look = (bc) => {
            for (const c of bc?.children ?? []) {
              const u = c.currentWindowGlobal?.documentURI?.spec ?? "";
              if (/^about:(neterror|blockedframe)\?/.test(u) && /[?&]e=(xfoBlocked|cspBlocked)/.test(u)) return new (top().URLSearchParams)(u.slice(u.indexOf("?") + 1)).get("u");
              const deeper = look(c);
              if (deeper) return deeper;
            }
            return null;
          };
          return look(top().gBrowser.selectedBrowser.browsingContext);
        },
        /** Pastes in the text box, the way Ctrl+V does. The page gets the text, and we don't look at it. */
        async paste() { const w = top(); w.gBrowser.selectedBrowser.focus(); w.goDoCommand("cmd_paste"); },
        /** What you copied, only for our own box for an address. */
        async copied() { return (await top().navigator.clipboard.readText().catch(() => "")).slice(0, 4000); },
        /** For share.js. The folder is next to Firefox's own one, and OpenClient puts it in your backup. */
        async readShared() {
          const mine = await IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "openclient-shared.json")).catch(() => null), others = [];
          for (const path of await IOUtils.getChildren(SHARED()).catch(() => [])) {
            if (!path.endsWith(".json") || (mine && PathUtils.filename(path) === `${mine.id}.json`)) continue;
            try { others.push((await IOUtils.readJSON(path)).items); } catch (e) { Cu.reportError(e); }
          }
          return { mine, others };
        },
        async writeShared(mine) {
          if (!/^[\w-]{8,40}$/.test(mine.id)) throw new Error("This computer has no good name.");
          await IOUtils.makeDirectory(SHARED(), { createAncestors: true, ignoreExisting: true });
          const out = PathUtils.join(SHARED(), `${mine.id}.json`);
          await IOUtils.writeJSON(out, { items: mine.items }, { tmpPath: `${out}.tmp` });
          const own = PathUtils.join(PathUtils.profileDir, "openclient-shared.json");
          await IOUtils.writeJSON(own, mine, { tmpPath: `${own}.tmp` });
        },
        /** The settings that extensions keep in "storage.sync". That's the place for settings that may go to your other
         *  computers. Everything else that they keep stays here. */
        async settings() {
          const { extensionStorageSync } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageSync.sys.mjs"), out = {};
          for (const a of await others()) {
            const x = WebExtensionPolicy.getByID(a.id)?.extension;
            if (x?.hasPermission("storage")) out[a.id] = await extensionStorageSync.get(x, null).catch(() => ({}));
          }
          return out;
        },
        async setSetting(id, name, value) {
          const { extensionStorageSync } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageSync.sys.mjs"), x = WebExtensionPolicy.getByID(id)?.extension;
          if (!x) return;
          if (value === null) await extensionStorageSync.remove(x, name); else await extensionStorageSync.set(x, { [name]: value });
        },
        async quit() { Services.startup.quit(Ci.nsIAppStartup.eForceQuit); },
      },
    };
  }
};
