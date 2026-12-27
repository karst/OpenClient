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

this.pad = class extends ExtensionAPI {
  getAPI() {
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
        async quit() { Services.startup.quit(Ci.nsIAppStartup.eForceQuit); },
      },
    };
  }
};
