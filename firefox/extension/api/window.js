"use strict";
// For pages where our own scripts may not come: the windows of your other extensions, like Bitwarden, and Firefox's own
// pages. Firefox keeps scripts of extensions out of there on purpose, and that's good for your passwords. So here the
// controller only does what a mouse and a keyboard can do: point, click, go to the next button, and type.
//
// This runs around the page, in Firefox's own window. It only asks a page which kind of box you're in.

var OCWindow = (w, ours, { Cc, Ci, Services, ExtensionParent }) => {
  const HTML = "http://www.w3.org/1999/xhtml", doc = w.document;
  const el = (cls, text = "", ...kids) => { const e = doc.createElementNS(HTML, "div"); e.className = cls; if (text) e.textContent = text; e.append(...kids); return e; };
  let host = null, room = null;
  const parts = {};
  function show(name, node) {
    if (!host) {
      if (!node) return;
      host = doc.createElementNS(HTML, "div");
      host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
      room = host.attachShadow({ mode: "closed" });
      const look = new w.CSSStyleSheet();
      look.replaceSync(OCStyle);
      room.adoptedStyleSheets = [look];
      doc.documentElement.append(host);
    }
    if (parts[name] === node) return;
    parts[name]?.remove();
    parts[name] = node ?? null;
    if (node) room.append(node);
  }
  /** The window of an extension, over the website. Firefox shows it the same way, but under a button that isn't here. */
  let over = null;
  const page = () => over?.browser ?? w.gBrowser.selectedBrowser;
  function open(extension, url) {
    shut();
    const browser = doc.createXULElement("browser"), back = doc.createElementNS(HTML, "div"), box = doc.createElementNS(HTML, "div");
    // The same settings as Firefox's own ExtensionPopups.sys.mjs. "popup" lets the extension work with the website under it:
    // as a tab, a password manager would only see itself.
    for (const [k, v] of Object.entries({ type: "content", disableglobalhistory: "true", messagemanagergroup: "webext-browsers", "webextension-view-type": "popup", autocompletepopup: "PopupAutoComplete", constrainpopups: "false", initialBrowsingContextGroupId: extension.policy.browsingContextGroupId, ...(extension.remote ? { remote: "true", remoteType: extension.remoteType, maychangeremoteness: "true" } : {}) })) browser.setAttribute(k, v);
    browser.style.cssText = "display:block;width:100%;height:100%";
    back.style.cssText = "position:fixed;inset:0;z-index:2147483646;background:#0009";
    box.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,92vw);height:min(760px,86vh);border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 14px 60px #000b";
    back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
    const start = () => {
      const mm = browser.messageManager;
      mm.loadFrameScript("chrome://extensions/content/ext-browser-content.js", false, true);
      mm.sendAsyncMessage("Extension:InitBrowser", { allowScriptsToClose: true, blockParser: false, fixedWidth: false, maxWidth: 800, maxHeight: 720, stylesheets: ["chrome://browser/content/extension-popup-panel.css"] });
      // The extension tells how large its window has to be.
      mm.addMessageListener("Extension:BrowserResized", ({ data }) => { if (data.width > 40 && data.height > 40) { box.style.width = `min(${Math.max(260, data.width)}px,92vw)`; box.style.height = `min(${Math.max(120, data.height)}px,86vh)`; } });
    };
    browser.addEventListener("DidChangeBrowserRemoteness", start);
    browser.addEventListener("DOMWindowClose", () => shut()); // the extension closes it itself, like after filling in a password
    over = { browser, back };
    box.append(browser); back.append(box); doc.documentElement.append(back);
    start();
    ExtensionParent.apiManager.emit("extension-browser-inserted", browser);
    try { extension.tabManager.addActiveTabPermission(w.gBrowser.selectedTab); } catch { /* it doesn't ask for that */ }
    browser.fixupAndLoadURIString(url, { triggeringPrincipal: extension.principal });
    browser.focus();
  }
  function shut() {
    if (!over) return;
    const { back } = over;
    over = null;
    clear();
    back.remove();
    w.gBrowser.selectedBrowser.focus();
  }
  w.gBrowser.tabContainer.addEventListener("TabSelect", shut); // it opened a page
  /** Is this a page that we have to help? */
  const mine = () => { if (over) return true; const u = page()?.currentURI?.spec ?? ""; return /^about:(?!blank|newtab|home)/.test(u) || (u.startsWith("moz-extension:") && !u.startsWith(ours)); };

  // ---- a real mouse and keyboard
  function key(name, { shift = false, text = false } = {}) {
    page().focus();
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!tip.beginInputTransactionForTests(w)) return;
    const codes = { Enter: 13, Backspace: 8, Tab: 9, ArrowLeft: 37, ArrowRight: 39, " ": 32 };
    const hold = new w.KeyboardEvent("", { key: "Shift", code: "ShiftLeft", keyCode: 16 });
    self = true;
    if (shift) tip.keydown(hold);
    const e = new w.KeyboardEvent("", { key: name, code: name.length > 1 ? name : "", keyCode: codes[name] ?? 0 }), kind = text ? 0 : tip.KEY_NON_PRINTABLE_KEY;
    tip.keydown(e, kind); tip.keyup(e, kind);
    if (shift) tip.keyup(hold);
    self = false;
  }
  const mouse = (type) => w.synthesizeMouseEvent(type, cursor.x, cursor.y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: type === "mousemove" ? 0 : 1, inputSource: 1 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: true });
  /** Which kind of box is chosen: "text", "password", or "" for a button. Only the kind: what's in it stays in the page. */
  const KIND = `data:,${encodeURIComponent(`{ let a = content.document.activeElement; for (let r; (r = a?.openOrClosedShadowRoot) && r.activeElement;) a = r.activeElement;
    const t = a?.localName === "input" ? a.type : a?.localName === "textarea" || a?.isContentEditable ? "text" : "";
    sendAsyncMessage("openclient:kind", t === "password" ? t : ["text", "search", "email", "url", "tel", "number"].includes(t) ? "text" : ""); }`)}`;
  const typing = () => new Promise((ok) => {
    const mm = page().messageManager, done = (kind) => { mm.removeMessageListener("openclient:kind", got); w.clearTimeout(late); ok(kind); };
    const got = (m) => done(m.data), late = w.setTimeout(() => done(""), 500);
    mm.addMessageListener("openclient:kind", got);
    mm.loadFrameScript(KIND, false);
  });

  // ---- the keyboard on the screen
  let board = null, cursor = null, used = 0, hinted = "";
  function openBoard(kind) {
    const k = new OCKeyboard(kind);
    let text = "";
    const draw = () => {
      const line = el("field", kind === "password" ? "•".repeat(text.length) : text.slice(-60));
      if (!text) line.append(el("", kind === "password" ? "Password" : "Type something"));
      const panel = el("panel keys live", "", line, ...k.rows().map((r, y) => el("line", "", ...r.map((c, x) => {
        const d = el(`key ${k.wide(c) ? c : ""}${y === k.at[0] && x === k.at[1] ? " on" : ""}`, k.label(c));
        d.addEventListener("click", (e) => { e.stopPropagation(); k.at = [y, x]; use(k.press()); });
        return d;
      }))));
      panel.addEventListener("mousedown", (e) => e.preventDefault()); // the text box keeps the focus
      show("panel", panel);
    };
    const use = (x) => {
      if (x.type) { for (const c of x.type) key(c, { text: true }); text += x.type; }
      else if (x.back) { key("Backspace"); text = text.slice(0, -1); }
      else if (x.paste) { page().focus(); w.goDoCommand("cmd_paste"); text += kind === "password" ? "••••" : " (pasted)"; }
      else if (x.left) key("ArrowLeft"); else if (x.right) key("ArrowRight");
      else if (x.done) { closeBoard(); key("Enter", { text: true }); return; }
      draw();
    };
    board = (b) => {
      if (["up", "down", "left", "right"].includes(b)) { k.move(b); draw(); }
      else if (b === "A") use(k.press());
      else if (b === "X") use({ back: true });
      else if (b === "Y") use({ type: " " });
      else if (b === "view") use({ paste: true });
      else if (b === "LT") { k.shift = !k.shift; draw(); }
      else if (b === "menu") use({ done: true });
      else if (b === "B") closeBoard();
    };
    draw();
  }
  function closeBoard() { board = null; show("panel", null); }

  function hints() {
    const list = board ? [["X", "Backspace"], ["Y", "Space"], ["LT", "Capitals"], ["⧉", "Paste"], ["☰", "Enter"], ["B", "Close"]]
      : [["A", cursor ? "Click" : "Choose"], ["X", "Tick"], ["Y", "Keyboard"], ["B", "Close this window"]];
    if (hinted === JSON.stringify(list) && parts.pill) return;
    hinted = JSON.stringify(list);
    show("pill", el("pill", "", ...list.map(([b, t]) => { const s = doc.createElementNS(HTML, "span"), n = doc.createElementNS(HTML, "b"); n.textContent = b; s.append(n, t); return s; })));
  }
  /** With a real mouse or keyboard: the same bar with keys, that you can click. Tab and Enter already work in these windows. */
  let woke = 0;
  function keyHints() {
    if (w.performance.now() - woke > 4000) { if (parts.pill) { hinted = ""; show("pill", null); } return; }
    if (hinted === "keys" && parts.pill) return;
    hinted = "keys";
    const item = (k, t, go) => {
      const s = doc.createElementNS(HTML, "span"), n = doc.createElementNS(HTML, "b");
      n.textContent = k; s.append(n, t);
      s.addEventListener("mousedown", (e) => e.preventDefault());
      s.addEventListener("click", (e) => { e.stopPropagation(); go(); });
      return s;
    };
    show("pill", el("pill live", "", item("Tab", "Next", () => key("Tab")), item("Esc", "Close this window", () => press("B")), item("Hold Esc", "Close Firefox", quit)));
  }
  const quit = () => Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  let esc = false, self = false;
  w.addEventListener("keydown", (e) => {
    if (!on || self) return;
    if (parts.pill && hinted !== "keys") clear();
    woke = w.performance.now(); keyHints();
    if (e.key !== "Escape" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!e.repeat) esc = true;
  }, true);
  w.addEventListener("keyup", (e) => { if (e.key !== "Escape" || !esc) return; e.preventDefault(); e.stopImmediatePropagation(); w.setTimeout(() => { esc = false; }, 50); }, true);
  function clear() { board = null; cursor = null; for (const k of Object.keys(parts)) show(k, null); }

  function press(b) {
    if (board) return board(b);
    if (b === "down" || b === "right" || b === "up" || b === "left") { cursor = null; show("dot", null); key("Tab", { shift: b === "up" || b === "left" }); }
    else if (b === "A" && cursor) { mouse("mousedown"); mouse("mouseup"); w.setTimeout(async () => { const kind = await typing(); if (kind && mine() && !board) { openBoard(kind); hints(); } }, 250); }
    else if (b === "A") typing().then((kind) => { if (!mine() || board) return; if (kind) openBoard(kind); else key("Enter", { text: true }); hints(); });
    else if (b === "X") key(" ", { text: true });
    else if (b === "Y") typing().then((kind) => { if (mine() && !board) { openBoard(kind || "text"); hints(); } });
    else if ((b === "LB" || b === "RB") && !over) w.gBrowser.tabContainer.advanceSelectedTab(b === "LB" ? -1 : 1, true);
    else if (b === "B" && over) shut();
    else if (b === "B" && w.gBrowser.tabs.length === 1 && [...Services.wm.getEnumerator("navigator:browser")].length > 1) w.close(); // a small window of its own
    else if (b === "B") { if (w.gBrowser.canGoBack && page().currentURI.schemeIs("about")) w.gBrowser.goBack(); else if (w.gBrowser.tabs.length > 1) w.gBrowser.removeCurrentTab(); else if (w.gBrowser.canGoBack) w.gBrowser.goBack(); }
  }

  // ---- the controller
  let was = null, held = {}, tick = 0, on = false, there = false;
  w.addEventListener("mousemove", (e) => { if (board && e.target === host) return; if (!on || w.performance.now() - used < 700) return; if (hinted !== "keys") clear(); woke = w.performance.now(); keyHints(); }, true);
  w.setInterval(() => { const now = mine(); if (now === on) return; on = now; was = null; held = {}; if (on) w.requestAnimationFrame(loop); else { esc = false; clear(); } }, 200);
  w.setInterval(() => { if (on && hinted === "keys") keyHints(); }, 500);
  function loop(t) {
    if (!on) return;
    w.requestAnimationFrame(loop);
    const dt = Math.min(50, t - tick); tick = t;
    if (Services.focus.activeWindow !== w || !mine()) { was = null; held = {}; esc = false; return; }
    const pad = OCButtons.read(w.navigator.getGamepads()), g = pad ?? { down: new Set(), lx: 0, ly: 0, rx: 0, ry: 0 };
    if (!was || (pad && !there)) { was ??= new Set(); for (const b of g.down) { was.add(b); held[b] = { at: Infinity }; } }
    there = !!pad;
    const [lx, ly, rx, ry] = [g.lx, g.ly, g.rx, g.ry].map(OCButtons.soft);
    if (g.down.size || lx || ly || rx || ry) { used = w.performance.now(); woke = 0; hints(); }
    if (esc) g.down.add("B");
    for (const b of g.down) {
      if (!was.has(b)) { held[b] = { at: t, next: t + 380 }; if (b !== "B" && b !== "menu") press(b); }
      const h = held[b];
      if (h && t > h.next && (["up", "down", "left", "right"].includes(b) || (b === "X" && board))) { h.next = t + 110; press(b); }
      if (b === "B" && h && !h.used && t - h.at > 1200) { h.used = true; quit(); }
    }
    for (const b of was) if (!g.down.has(b)) { const h = held[b]; delete held[b]; if (h && !h.used && (b === "menu" ? board : b === "B" && t - h.at < 600)) press(b); }
    was = new Set(g.down);
    if (board) return;
    if (lx || ly) {
      const r = page().getBoundingClientRect(), speed = w.innerWidth * 0.0009 * dt;
      cursor ??= { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      cursor.x = Math.min(r.right - 2, Math.max(r.left + 1, cursor.x + lx * speed)); cursor.y = Math.min(r.bottom - 2, Math.max(r.top + 1, cursor.y + ly * speed));
      if (!parts.dot) show("dot", el("dot"));
      parts.dot.style.cssText = `left:${cursor.x}px;top:${cursor.y}px`;
      mouse("mousemove");
    }
    if (rx || ry) { const at = cursor ?? { x: w.innerWidth / 2, y: w.innerHeight / 2 }; w.windowUtils.sendWheelEvent(at.x, at.y, rx * 1.4 * dt, ry * 1.4 * dt, 0, 0, 0, 0, 0, 0); }
    if (woke === 0 && parts.pill) hints();
  }
  return { open };
};
