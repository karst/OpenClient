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
const DONE = () => PathUtils.join(PathUtils.profileDir, "openclient-extensions.json");

const loaded = {};
/** Runs one of our files with the rights of Firefox itself. */
async function load(extension, file, name) {
  loaded.box ??= new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxName: "OpenClient" });
  (await ChromeUtils.compileScript(extension.baseURI.resolve(file))).executeInGlobal(loaded.box);
  return Cu.evalInSandbox(name, loaded.box);
}

this.pad = class extends ExtensionAPI {
  onStartup() {
    const { extension } = this;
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
      const start = (w) => { if (w.gBrowser && !w.openclientPad) { w.openclientPad = true; around(w, `moz-extension://${extension.uuid}/`, { Cc, Ci, Services }); } };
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
            const page = (m?.action ?? m?.browser_action)?.default_popup || m?.page_action?.default_popup || a.optionsURL;
            return { title: a.name, url: page && at ? Services.io.newURI(page, null, Services.io.newURI(at)).spec : "" };
          }).filter((x) => x.url).sort((a, b) => a.title.localeCompare(b.title));
        },
        /** Opens such a window as a tab. Firefox has no place to show it, because there's no toolbar here. */
        async show(url) {
          if (!(await this.windows()).some((x) => x.url === url)) throw new Error("This extension isn't there.");
          const { gBrowser } = top();
          gBrowser.selectedTab = gBrowser.addTrustedTab(url);
        },
        async quit() { Services.startup.quit(Ci.nsIAppStartup.eForceQuit); },
      },
    };
  }
};
