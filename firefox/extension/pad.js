"use strict";
// Listens to the controller and moves over the page. The outer page (frame 0) reads the buttons and draws the menu and
// the keyboard. Frames inside the page only do what the outer page asks them.
//
// A real keyboard does the same as the controller: arrows, Enter or Space (A), Esc (B), F1 (menu), F6 (X) and F7 (Y), like
// in OpenClient itself. In a text box it just types. With a mouse you only see the bar with keys, and you can click it.
// The keyboard on the screen is only for a controller.

(() => {
  if (window.openclientPad) return;
  window.openclientPad = true;
  const P = OCPage, isTop = window === window.top, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const send = (job, more = {}) => browser.runtime.sendMessage({ job, ...more }).catch((e) => { console.debug("OpenClient:", job, e?.message ?? e); return null; });
  const me = { real: false, locked: null, frame: 0, home: "" };
  const hello = send("hello").then((h) => { if (!h) return; Object.assign(me, h); for (const k of Object.keys(P.site)) if (h.site?.[k]) P.site[k] = h.site[k]; me.keysOnly = h.site?.seek === "keys"; me.player = h.site?.player ?? ""; });
  const tell = (frame, message) => send("tell", { frame, message });
  const idOf = (f) => { try { return browser.runtime.getFrameId(f); } catch { return -1; } };
  const inner = (f, message) => { const id = idOf(f); return id > 0 ? tell(id, message) : Promise.resolve(null); };
  const toTop = (message) => (isTop ? answer(message, me.frame) : tell(0, message));

  // ---------------------------------------------------------------- drawing

  const el = (cls, text = "", ...kids) => { const e = document.createElement("div"); e.className = cls; if (text) e.textContent = text; e.append(...kids); return e; };
  let host = null, room = null;
  const parts = {};
  /** Shows or hides one part. It lives in a box of its own, so the website's style can't change it. */
  function show(name, node) {
    if (!host?.isConnected) {
      if (!node || !document.documentElement) return;
      if (!host) {
        host = document.createElement("div");
        host.id = "openclient-pad";
        host.popover = "manual"; // "popover" keeps it above everything, also above a full screen video
        host.style.cssText = "all:initial;position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;pointer-events:none;overflow:visible";
        room = host.attachShadow({ mode: "closed" });
        const style = document.createElement("style");
        style.textContent = OCStyle;
        room.append(style);
      }
      document.documentElement.append(host);
      try { host.showPopover(); } catch { /* not in the page yet */ }
    }
    if (parts[name] === node) return;
    parts[name]?.remove();
    parts[name] = node ?? null;
    if (node) room.append(node);
  }
  /** On top again, after a window of the website or full screen. Not without a reason: Bitwarden's menu in a text box stops if
   *  something keeps going over it. */
  const above = () => { if (host?.isConnected && (document.fullscreenElement || document.querySelector(":modal"))) try { host.hidePopover(); host.showPopover(); } catch { /* fine */ } };
  document.addEventListener("fullscreenchange", above);

  // ---------------------------------------------------------------- choosing things, in every frame

  let now = null, child = null, last = null, ringOn = false, passing = false, put = null;
  const seenRow = new WeakMap(), empty = new WeakSet();
  const rect = (e) => e.getBoundingClientRect();
  const ok = (e) => e?.isConnected && P.usable(e);

  let lastRing = null;
  function drawRing() {
    if (!ringOn) return;
    requestAnimationFrame(drawRing);
    if (!now?.isConnected || child) { if (parts.ring) show("ring", null); lastRing = null; return; }
    const r = rect(now), s = `left:${r.left - 6}px;top:${r.top - 6}px;width:${r.width + 12}px;height:${r.height + 12}px`;
    if (!parts.ring) { show("ring", el("ring")); lastRing = null; }
    if (s !== lastRing) { lastRing = s; parts.ring.style.cssText = s; last = r; }
  }
  function ring(on) {
    if (on === ringOn) return;
    ringOn = on;
    if (on) drawRing(); else { show("ring", null); if (child) inner(child, { ask: "ring", on: false }); }
  }

  async function choose(e, dir) {
    if (e.localName === "iframe") {
      const r = await inner(e, { ask: "enter", dir });
      if (r !== "ok") { empty.add(e); return false; }
      now = e; child = e; ring(true);
      return true;
    }
    now = e; child = null;
    const box = P.row(e), r = rect(e);
    if (box) seenRow.set(box, e);
    const q = box && P.scrolls(box) ? rect(box) : { left: 0, right: innerWidth };
    if (r.top < innerHeight * 0.12 || r.bottom > innerHeight * 0.88 || r.left < Math.max(0, q.left) || r.right > Math.min(innerWidth, q.right)) {
      if (!P.fixed(e)) e.scrollIntoView({ block: r.height > innerHeight * 0.8 ? "nearest" : "center", inline: "nearest", behavior: "smooth" });
    }
    passing = true;
    e.focus({ preventScroll: true });
    passing = false;
    ring(true);
    return true;
  }
  /** What was chosen can be gone, because the page drew itself again. Then take what is at that place now. */
  function current() {
    if (child ? child.isConnected : ok(now)) return now;
    child = null;
    now = null;
    if (!last) return null;
    const at = [last.left + last.width / 2, last.top + last.height / 2];
    const far = (e) => { const r = rect(e); return Math.hypot(r.left + r.width / 2 - at[0], r.top + r.height / 2 - at[1]); };
    const near = P.choices().filter((e) => e.localName !== "iframe" && far(e) < 260).sort((a, b) => far(a) - far(b)).find((e) => !P.covered(e));
    return (now = near ?? null);
  }
  const scroller = (from) => P.closest(from ?? document.body, (e) => e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY)) ?? document.scrollingElement;

  async function move(dir) {
    if (child?.isConnected) {
      const r = await inner(child, { ask: "move", dir });
      if (r === "ok") return "ok";
      inner(child, { ask: "drop" });
      now = child; child = null;
    }
    const here = current();
    if (!here) { const f = P.first(); if (f && await choose(f, dir)) return "ok"; return scrollOn(dir, null); }
    const side = dir === "left" || dir === "right";
    if (side && here.matches('input[type="range"],[role="slider"]')) { here.focus(); await send("key", { key: dir === "left" ? "ArrowLeft" : "ArrowRight" }); return "ok"; }
    // Now and then the best one is a frame without anything in it. Then take the next best.
    for (let i = 0; i < 5; i++) {
      const skip = new Set(P.find("iframe").filter((f) => empty.has(f)));
      let to = P.next(dir, rect(here), here, skip);
      if (side) {
        const box = P.row(here);
        if (!to || (box && !P.inside(to, box))) {
          const a = P.arrow(here, dir);
          if (a && a !== to) return turn(a, here, dir);
          if (box && P.scrolls(box)) { const can = dir === "right" ? box.scrollLeft + box.clientWidth < box.scrollWidth - 4 : box.scrollLeft > 4; if (can) { box.scrollBy({ left: (dir === "right" ? 0.7 : -0.7) * box.clientWidth, behavior: "smooth" }); return "ok"; } }
          if (box) return "edge";
        }
      } else if (to) {
        // Back to where you were in that row.
        const box = P.row(to), old = box && box !== P.row(here) ? seenRow.get(box) : null;
        if (old && ok(old) && rect(old).left >= -2 && rect(old).right <= innerWidth + 2) to = old;
      }
      if (!to) return side ? "edge" : scrollOn(dir, here);
      if (await choose(to, dir)) return "ok";
    }
    return "edge";
  }
  /** Nothing to choose that way: scroll, so there's something new to choose. */
  function scrollOn(dir, from) {
    if (dir === "left" || dir === "right") return "edge";
    const s = scroller(from), before = s.scrollTop, room = dir === "down" ? s.scrollHeight - s.clientHeight - before : before;
    if (room < 3) return "edge";
    s.scrollBy({ top: (dir === "down" ? 0.6 : -0.6) * innerHeight, behavior: "smooth" });
    return "ok";
  }
  /** Presses the arrow of a row, and goes to the first new tile. */
  async function turn(arrow, from, dir) {
    const old = rect(from), box = P.row(from);
    arrow.click();
    await sleep(120);
    for (let i = 0, was = null; i < 14; i++) {
      await sleep(100);
      // Wait until the row stands still.
      const all = P.choices().filter((e) => { const r = rect(e); return e !== arrow && e.localName !== "iframe" && r.left >= -4 && r.right <= innerWidth + 4 && Math.min(r.bottom, old.bottom) - Math.max(r.top, old.top) > old.height * 0.5 && (!box?.isConnected || P.inside(e, box)) && Math.abs(r.width - old.width) < old.width * 0.6; });
      const x = all.map((e) => Math.round(rect(e).left)).join();
      if (all.length && x === was) {
        all.sort((a, b) => rect(a).left - rect(b).left);
        const to = dir === "right" ? all.find((e) => e !== from) : all.filter((e) => e !== from).at(-1);
        if (to) await choose(to, dir);
        return "ok";
      }
      was = x;
    }
    return "ok";
  }

  const spot = (x, y) => ({ x: (window.mozInnerScreenX + x) * devicePixelRatio, y: (window.mozInnerScreenY + y) * devicePixelRatio });
  /** `kind`: "move" or "click". */
  const mouse = (kind, x, y) => send("mouse", { kind, ...spot(x, y) });
  async function click(e) {
    const r = rect(e), x = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2, y = (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2;
    if (me.real && !P.covered(e)) await mouse("click", x, y); else e.click();
  }

  let field = null;
  async function press() {
    if (child?.isConnected) return inner(child, { ask: "press" });
    const e = current();
    if (!e) return null;
    const t = P.tile(e);
    if (t?.play) { send("remember", { url: location.href, link: P.closest(e, (x) => x.matches("a[href]"))?.getAttribute("href") ?? e.querySelector("a[href]")?.getAttribute("href") }); location.assign(t.play); return "gone"; }
    if (e.localName === "select") {
      const list = [...e.options].filter((o) => !o.disabled);
      const i = await toTop({ ask: "pick", title: P.label(e) || "Choose", list: list.map((o) => ({ title: o.label, on: o.selected })) });
      if (typeof i === "number" && list[i]) { e.value = list[i].value; for (const k of ["input", "change"]) e.dispatchEvent(new Event(k, { bubbles: true })); }
      return "ok";
    }
    if (P.isText(e)) { e.focus(); await click(e); if (!P.isText(P.focused())) e.focus(); write_(e); return "ok"; }
    if (e.matches("a[href]")) send("remember", { url: location.href, link: e.getAttribute("href") });
    await click(e);
    return "ok";
  }
  async function info() {
    if (child?.isConnected) return inner(child, { ask: "info" });
    const e = current();
    if (!e) return null;
    const t = P.tile(e);
    if (t?.info) { send("remember", { url: location.href, link: P.closest(e, (x) => x.matches("a[href]"))?.getAttribute("href") }); location.assign(t.info); return null; }
    // Most sites show more about something when the mouse is on it.
    const r = rect(e);
    if (me.real) await mouse("move", r.left + r.width / 2, r.top + r.height / 2);
    const link = e.closest("a[href]"), to = link ? new URL(link.href, location.href) : null;
    return { text: [P.label(e).slice(0, 200) || "No name", to && to.host !== location.host ? to.host : ""].filter(Boolean).join("\n") };
  }

  // Typing. The keyboard is in the outer page, the text box can be in any frame.
  function write_(e) { field = e; toTop({ ask: "keyboard", frame: me.frame, ...state(e) }); }
  const state = (e) => ({ value: e.value ?? e.innerText ?? "", kind: e.type === "password" ? "password" : ["url", "email"].includes(e.type) ? "url" : "text", name: P.label(e) || e.placeholder || e.name || "", login: signIn() });
  /** Is this a page to sign in on? */
  const signIn = () => P.find('input[type="password"],input[autocomplete~="username"],input[type="email"]').some(P.usable);
  async function write({ key }) {
    // Some sites jump to the next box by themselves, like for a code from an e-mail.
    const f = P.focused(), e = P.isText(f) ? f : field;
    if (!e?.isConnected) return null;
    field = e;
    e.focus();
    if (key.type) {
      if (!document.execCommand("insertText", false, key.type) && "value" in e) { e.setRangeText(key.type, e.selectionStart ?? e.value.length, e.selectionEnd ?? e.value.length, "end"); e.dispatchEvent(new InputEvent("input", { bubbles: true, data: key.type, inputType: "insertText" })); }
    } else if (key.back) document.execCommand("delete");
    else if (key.paste) { await send("paste"); await sleep(150); }
    else if (key.left || key.right) await send("key", { key: key.left ? "ArrowLeft" : "ArrowRight" });
    else if (key.done) {
      const all = e.form ? [...e.form.elements].filter((x) => P.isText(x) && P.usable(x)) : [], next = e.type === "search" ? null : all[all.indexOf(e) + 1];
      if (next) { await choose(next, "down"); write_(next); return { stay: true }; }
      if (e.localName === "textarea") return null;
      if (me.real) await send("key", { key: "Enter" }); else e.form?.requestSubmit();
      return null;
    }
    return P.isText(P.focused()) ? state(P.focused()) : null;
  }

  // Watching a video that fills the page.
  const largeFrame = () => P.find("iframe").find((f) => { const r = rect(f); return f === document.fullscreenElement || (r.width * r.height > 0.85 * innerWidth * innerHeight && P.usable(f)); });
  let seeking = false;
  async function watch({ how, by }) {
    const v = P.watching();
    if (!v) { const f = largeFrame(); return f ? inner(f, { ask: "watch", how, by }) : null; }
    if (how === "toggle") { if (v.paused) await v.play().catch(() => {}); else v.pause(); }
    if (how === "seek" && !seeking) {
      seeking = true;
      try {
        const before = v.currentTime;
        window.focus();
        if (!P.isText(P.focused())) P.focused()?.blur?.();
        // Most players know the arrow keys. Changing the time ourselves makes some of them stop.
        if (me.real) { await send("key", { key: by < 0 ? "ArrowLeft" : "ArrowRight" }); await sleep(300); }
        if (!me.keysOnly && !v.seeking && Math.abs(v.currentTime - before) < 2 && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration - 1, Math.max(0, before + by));
      } finally { seeking = false; }
    }
    if (how === "skip") { const b = P.skipper(); if (b) await click(b); }
    if (how === "wake" && me.real) { const r = rect(v); wiggle = !wiggle; await mouse("move", r.left + r.width / 2 + (wiggle ? 8 : 0), r.top + r.height * 0.6); }
    const b = P.skipper();
    return { paused: v.paused, at: v.currentTime, of: Number.isFinite(v.duration) ? v.duration : 0, skip: b ? P.label(b).slice(0, 30) : "" };
  }
  let wiggle = false;

  // ---------------------------------------------------------------- questions from other frames, and from background.js

  async function answer(m, frame) {
    switch (m.ask) {
      case "there": return true;
      case "move": return move(m.dir);
      case "enter": {
        // Coming from above? Then start at the top.
        const at = { down: (r) => r.top, up: (r) => -r.bottom, right: (r) => r.left, left: (r) => -r.right }[m.dir];
        const f = P.choices().filter((e) => e.localName !== "iframe" && !P.covered(e)).sort((a, b) => at(rect(a)) - at(rect(b)))[0] ?? P.first();
        return f && (await choose(f, m.dir)) ? "ok" : "empty";
      }
      case "ring": ring(m.on); return "ok";
      case "press": return press();
      case "info": return info();
      case "write": return write(m);
      case "watch": return watch(m);
      case "drop": now = child = null; ring(false); return "ok";
      case "outer": outer = { given: m.given, layer: m.layer }; return null;
      case "fake": fake = { key: m.key, until: Date.now() + 500 }; return true;
      default: return isTop ? main(m, frame) : null;
    }
  }
  browser.runtime.onMessage.addListener((m) => (m?.ask ? answer(m) : undefined));

  // A real mouse or keyboard. Our own clicks look the same, but those only come right after a press on the controller.
  let mx = null, my = null, told = 0;
  /** What the outer page has open, and if the website gets everything. `fake`: a key that we press ourselves, for the website. */
  let outer = { given: false, layer: "" }, fake = null;
  const KEYS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "A", " ": "A", Escape: "B", F1: "menu", F6: "X", F7: "Y" };
  const held_ = new Map();
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing) return;
    if (fake && Date.now() < fake.until && fake.key === e.key) { fake = null; return; }
    const alone = !e.ctrlKey && !e.altKey && !e.metaKey, t = P.focused(), text = P.isText(t);
    if (outer.layer === "typing" && alone && (e.key.length === 1 || e.key === "Backspace")) { stop(e); toTop({ ask: "type", key: e.key === "Backspace" ? { back: true } : { type: e.key } }); return; }
    const b = KEYS[e.key], own = b === "B" || b === "X" || b === "Y" || b === "menu";
    // Boxes, lists and sliders need these keys themselves.
    const theirs = !own && !outer.layer && (text || t?.matches?.('select,input[type="range"],[role="slider"],[role="spinbutton"]'));
    if (!b || !alone || e.shiftKey || theirs || (outer.given && b !== "menu")) { if (!["Shift", "Control", "Alt", "Meta"].includes(e.key) && !outer.given) toTop({ ask: "human", typing: true }); return; }
    stop(e);
    if (e.repeat || held_.has(e.code)) return;
    held_.set(e.code, b);
    // Esc in a text box: only out of the box, and not also to the page before.
    const leave = b === "B" && text && !outer.layer;
    if (leave) t.blur();
    toTop({ ask: "key", b, on: true, leave });
  }, true);
  const letGo = (code) => { const b = held_.get(code); if (!b) return false; held_.delete(code); toTop({ ask: "key", b, on: false }); return true; };
  addEventListener("keyup", (e) => { if (e.isTrusted && letGo(e.code)) stop(e); }, true);
  addEventListener("blur", (e) => { if (e.target === window) for (const code of [...held_.keys()]) letGo(code); }, true);
  addEventListener("paste", (e) => { if (outer.layer !== "typing") return; const type = e.clipboardData?.getData("text").replace(/\s+/g, " ").trim(); stop(e); if (type) toTop({ ask: "type", key: { type } }); }, true);
  if (!isTop) toTop({ ask: "outer?" }).then((o) => { if (o) outer = o; });
  const human = (e) => {
    if (!e.isTrusted) return;
    if (e.type === "mousemove") { const far = mx !== null && Math.abs(e.screenX - mx) + Math.abs(e.screenY - my) > 3; mx = e.screenX; my = e.screenY; if (!far) return; }
    if (e.type === "mousemove" && Date.now() - told < 250) return;
    told = Date.now();
    const inside = e.target?.id === "openclient-pad"; // on our own keyboard, menu or bar
    toTop({ ask: "human", inside, outside: e.type === "mousedown" && !inside });
  };
  for (const k of ["mousemove", "mousedown"]) addEventListener(k, human, { capture: true, passive: true });
  // Chose a text box with the cursor? The outer page decides if a controller did that.
  addEventListener("click", (e) => { const t = e.composedPath()[0]; if (e.isTrusted && t instanceof Element && P.isText(t)) toTop({ ask: "clicked", touch: e.pointerType === "touch" }).then((yes) => { if (yes && P.isText(P.focused())) write_(P.focused()); }); }, true);
  // The website itself went to a text box, like to your password after you chose your name. For other boxes only if that
  // comes from your press on this page: many sites start with the focus in their search box.
  addEventListener("focusin", (e) => {
    const t = e.composedPath()[0];
    if (passing || !(t instanceof Element) || !P.isText(t)) return;
    const secret = t.type === "password" || t.autocomplete === "one-time-code";
    if ((!secret && performance.now() < 3000) || t.value) return; // filled in already, like by Bitwarden
    put = t;
    setTimeout(async () => { if (P.focused() === t && (await toTop({ ask: "jumped", secret })) && P.focused() === t) { now = t; child = null; write_(t); } }, 250);
  }, true);
  // Mozilla's store for extensions: the button there only works here with our own question.
  if (location.host === "addons.mozilla.org") addEventListener("click", (e) => {
    const a = e.composedPath().find((x) => x instanceof Element && x.localName === "a" && /^https:\/\/addons\.mozilla\.org\/firefox\/downloads\/.*\.xpi/.test(x.href));
    if (!a || !me.real) return;
    e.preventDefault(); e.stopImmediatePropagation();
    toTop({ ask: "extend", url: a.href, name: document.querySelector("h1.AddonTitle")?.firstChild?.textContent?.trim() || "this extension" });
  }, true);
  // In a tile with one website, the shortcuts for the address bar do nothing.
  addEventListener("keydown", (e) => { if (me.locked && ((e.ctrlKey || e.metaKey) && !e.shiftKey && ["l", "k", "o", "j", "e"].includes(e.key.toLowerCase()) || e.altKey && e.key.toLowerCase() === "d" || e.key === "F6")) { e.preventDefault(); e.stopPropagation(); } }, true);

  if (!isTop) return;

  // ---------------------------------------------------------------- the outer page: buttons, menu, keyboard

  // "pad", "keys" (a real keyboard) or "mouse"
  let mode = "mouse", woke = 0, pressed = 0, layer = null, controls = 0, cursor = null, given = false, busy = false, touched = 0;
  let state_ = null; // of the video, from watch()
  const pad = () => mode === "pad";
  /** The name of a button, on what you use now. */
  const NAMES = { A: "Enter", B: "Esc", X: "F6", Y: "F7", "☰": "F1", "▲": "↑" };
  const name_ = (b) => (pad() ? b : NAMES[b] ?? b);
  /** Every frame has to know if the keys are for our menu, or for the website. */
  const share = () => { outer = { given, layer: layer?.kind ?? "" }; send("all", { message: { ask: "outer", ...outer } }); };
  const keysDown = new Map(); let leaving = false, touch = false;

  async function main(m, frame) {
    switch (m.ask) {
      case "human":
        // A tap on our keyboard or menu, like on the screen of a Steam Deck, comes in as a mouse. Then they have to stay.
        if (m.inside) { woke = Date.now(); return null; }
        if (Date.now() - pressed < 700) return null; // that was our own click
        if (m.outside && layer && !pad()) close();
        quiet();
        if (!m.typing) { woke = Date.now(); hints(); }
        return null;
      case "outer?": return outer;
      case "type": if (layer?.kind === "typing") layer.type(m.key); return null;
      case "key":
        // Every press takes at least one drawing of the screen, or the loop below would miss a quick one.
        if (!m.on) { const n = keysDown.get(m.b); setTimeout(() => { if (keysDown.get(m.b) === n) keysDown.delete(m.b); }, 50); return null; }
        if (pad()) { cursor = null; show("dot", null); if (layer?.kind === "keyboard") close(); }
        if (mode !== "keys") { mode = "keys"; above(); if (!given && !layer && now) ring(true); }
        if (m.b === "B") leaving = !!m.leave;
        keysDown.set(m.b, Date.now()); woke = Date.now();
        return null;
      case "clicked": if (m.touch && !layer) return (touch = true); return pad() && Date.now() - pressed < 900 && !layer;
      case "jumped": return pad() && !layer && Date.now() - pressed < (m.secret ? 15000 : 2500);
      case "keyboard": if (pad() || touch) openKeyboard({ frame: m.frame, ...m }); return null;
      case "say": toast(m.text, 5000); return null;
      case "extend": {
        const go = async () => { toast(`Adding ${m.name}...`, 60000); const r = await send("extend", { url: m.url }); toast(r?.name ? `${r.name} is added` : `That didn't work. ${r?.error ?? ""}`, 5000); };
        openMenu(`Add ${m.name}?`, [{ title: "Add to Firefox", note: "this page shows what it may do", go }, { title: "Cancel", go() {} }]);
        return null;
      }
      case "pick": return new Promise((done) => openMenu(m.title, m.list.map((x, i) => ({ title: x.title, on: x.on, go: () => done(i) })), () => done(null)));
      default: return null;
    }
  }
  /** You used the mouse, or you typed: everything of the controller goes away. A menu that you opened without it stays. */
  function quiet() {
    if (mode === "mouse") return;
    const all = pad();
    mode = "mouse"; controls = 0; cursor = null;
    ring(false);
    for (const k of ["dot", "hold"]) show(k, null);
    if (!all) return;
    layer?.gone?.(); layer = null; share();
    for (const k of ["pill", "panel", "toast"]) show(k, null);
  }
  let toastTimer = 0;
  function toast(text, ms = 2200) { show("toast", el("toast", text)); clearTimeout(toastTimer); toastTimer = setTimeout(() => show("toast", null), ms); }
  const time = (s) => { s = Math.floor(s); const p = (n) => String(n).padStart(2, "0"); return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };

  let hints_ = "";
  function hints() {
    // Without a controller, the bar goes away when you don't do anything for a while.
    if (given || (!pad() && !layer && Date.now() - woke > 4000)) { hints_ = ""; return show("pill", null); }
    if (!pad()) return keyHints();
    const list = layer?.kind === "keyboard" ? [["X", "Backspace"], ["Y", "Space"], ["LT", "Capitals"], ["⧉", "Paste"], ...(layer.vault ? [["RT", "Bitwarden"]] : []), ["☰", "Done"], ["B", "Close"]]
      : layer ? [["A", "Choose"], ["B", "Close"]]
      : state_ && !controls ? (state_.skip ? [["Y", state_.skip]] : state_.paused ? [["A", "Play"], ["X", "Info"], ["▲", "Controls"], ["B", "Back"]] : [])
      : [["A", cursor ? "Click" : "Choose"], ["X", "Info"], ["Y", me.locked ? "Search" : "Address"], ["☰", "Menu"], ["B", "Back"]];
    const key = JSON.stringify(list);
    if (key === hints_ && (parts.pill || !list.length)) return;
    hints_ = key;
    show("pill", list.length ? el("pill", "", ...list.map(([b, t]) => { const s = document.createElement("span"), k = document.createElement("b"); k.textContent = b; s.append(k, t); return s; })) : null);
  }

  /** The same bar with keys. You can click it too. During a video it's at the top, because the player's buttons are below. */
  function keyHints() {
    const keys = mode === "keys", quit = ["Hold Esc", "Close Firefox", () => send("quit")], can = (k, t, b) => [k, t, () => run(b)];
    const list = layer?.kind === "keyboard" ? [can("Esc", "Close", "B")]
      : layer?.kind === "typing" ? [can("Enter", "Go", "A"), can("Esc", "Close", "B")]
      : layer ? [can("Enter", "Choose", "A"), can("Esc", "Close", "B")]
      : state_ && !controls ? (keys && !state_.paused ? [] : [can("Space", state_.paused ? "Play" : "Pause", "A"), ...(state_.skip ? [can("F7", state_.skip, "Y")] : []), can("F1", "Menu", "menu"), can("Esc", "Back", "B"), quit])
      : [...(keys ? [can("Enter", "Choose", "A"), can("F6", "Info", "X")] : []), can("F7", me.locked ? "Search" : "Address", "Y"), can("F1", "Menu", "menu"), can("Esc", "Back", "B"), quit];
    const key = JSON.stringify([!!state_, list]);
    if (key === hints_ && (parts.pill || !list.length)) return;
    hints_ = key;
    show("pill", list.length ? el(`pill live${state_ && !layer ? " top" : ""}`, "", ...list.map(([k, t, go]) => {
      const s = document.createElement("span"), n = document.createElement("b");
      n.textContent = k; s.append(n, t);
      s.addEventListener("mousedown", (e) => e.preventDefault()); // the page keeps the focus
      s.addEventListener("click", (e) => { if (!e.isTrusted) return; e.stopPropagation(); woke = Date.now(); go(); });
      return s;
    })) : null);
  }

  // ---- menu
  function openMenu(title, items, gone) {
    const l = { kind: "menu", at: Math.max(0, items.findIndex((x) => x.on)), gone };
    if (items[l.at]?.head) l.at++;
    const draw = () => {
      const from = Math.max(0, Math.min(l.at - 5, items.length - 12));
      const panel = el("panel menu live", "", Object.assign(document.createElement("h2"), { textContent: title }), ...items.slice(from, from + 12).map((x, i) => {
        if (x.head) return el("head", x.head);
        const d = el(`item${from + i === l.at ? " on" : ""}`, x.title);
        if (x.note) d.append(Object.assign(document.createElement("small"), { textContent: x.note }));
        d.addEventListener("click", (e) => { if (!e.isTrusted) return; e.stopPropagation(); l.at = from + i; draw(); l.press("A"); hints(); });
        return d;
      }));
      panel.addEventListener("mousedown", (e) => e.preventDefault());
      panel.addEventListener("wheel", (e) => { e.preventDefault(); e.stopPropagation(); const to = l.at + Math.sign(e.deltaY); if (to >= 0 && to < items.length) l.press(e.deltaY > 0 ? "down" : "up"); });
      show("panel", panel);
    };
    l.press = (b) => {
      if (b === "up" || b === "down") { const step = b === "up" ? -1 : 1; do l.at = (l.at + step + items.length) % items.length; while (items[l.at].head); draw(); }
      else if (b === "A") { const x = items[l.at]; if (x.stay) { x.go(); return; } l.gone = null; close(); x.go(); }
      else if (b === "B" || b === "menu") close();
    };
    layer?.gone?.();
    layer = l; share();
    draw(); hints();
  }
  function close() { const l = layer; layer = null; touch = false; share(); show("panel", null); l?.gone?.(); hints(); }

  async function mainMenu() {
    const { tabs = [], marks = [], mine = [] } = (await send("places")) ?? {};
    const windows = (await send("windows")) ?? [], vault = windows.find((x) => x.id === VAULT);
    const zoom = (by) => async () => { const z = await send("zoom", { by }); if (z) toast(`${Math.round(z * 100)}%`); };
    const go = (url) => () => send("go", { text: url });
    openMenu(me.locked ? me.locked.name : "Menu", [
      { title: "Continue", go() {} },
      ...(vault && signIn() ? [{ title: "Fill in your password", note: "with Bitwarden", go: () => send("show", { url: vault.url }) }] : []),
      ...(me.locked ? [{ title: `Start of ${me.locked.name}`, go: () => send("home") }] : [{ title: "Address or search", go: address }, { title: "Start page", go: () => send("home") }]),
      { title: "Load this page again", go: () => send("reload") },
      { title: "Bigger", go: zoom(0.1), stay: true }, { title: "Smaller", go: zoom(-0.1), stay: true },
      { title: pad() ? "Let the website use the controller" : "Let the website use all keys", note: "for games", go: give },
      ...(me.locked ? [] : [
        { title: marks.some((b) => b.url === location.href) ? "Remove this bookmark" : "Bookmark this page", go: async () => toast((await send("mark")) ? "Bookmarked" : "Bookmark removed") },
        { title: "New tab", go: () => send("tab", { fresh: true }) }, { title: "Close this tab", go: () => send("tab", { close: true }) },
      ]),
      ...(windows.length ? [{ title: "Extensions", note: windows.map((x) => x.title.split(/ [-–:] /)[0]).join(", "), go: () => openMenu("Extensions", windows.map((x) => ({ title: x.title, go: () => send("show", { url: x.url }) }))) }] : []),
      { title: "Close and go back to OpenClient", go: () => send("quit") },
      ...(tabs.length > 1 && !me.locked ? [{ head: "Tabs" }, ...tabs.filter((t) => !t.here).map((t) => ({ title: t.title, go: () => send("tab", { id: t.id }) }))] : []),
      ...(mine.length ? [{ head: "Your websites" }, ...mine.map((x) => ({ title: x.title, go: go(x.url) }))] : []),
      ...(marks.length ? [{ head: "Bookmarks" }, ...marks.map((x) => ({ title: x.title, go: go(x.url) }))] : []),
    ]);
  }
  function give() { given = true; ring(false); cursor = null; show("dot", null); share(); hints(); toast(pad() ? "The website has the controller now.\nHold ☰ to take it back." : "The website gets all keys now.\nHold F1 to take them back.", 4000); }

  // ---- keyboard
  const VAULT = "{446900e4-71c2-419f-a6a7-df9c091e268b}"; // Bitwarden
  function openKeyboard({ frame, value = "", kind = "text", name = "", login = false, done }) {
    const real = !!done && !pad(); // you have a real keyboard, so only show the box
    const k = new OCKeyboard(kind), l = { kind: real ? "typing" : "keyboard" };
    let text = value;
    const draw = () => {
      const line = el("field", kind === "password" ? "•".repeat(text.length) : text.slice(-60));
      if (!text) line.append(Object.assign(document.createElement("i"), { textContent: name || "Type something" }));
      const panel = el("panel keys live", "", line, ...(real ? [] : k.rows()).map((r, y) => el("line", "", ...r.map((c, x) => {
        const d = el(`key ${k.wide(c) ? c : ""}${y === k.at[0] && x === k.at[1] ? " on" : ""}`, k.label(c));
        d.addEventListener("click", (e) => { if (!e.isTrusted) return; e.stopPropagation(); k.at = [y, x]; use(k.press()); });
        return d;
      }))));
      panel.addEventListener("mousedown", (e) => e.preventDefault()); // the text box keeps the focus
      show("panel", panel);
    };
    if (login && !done) send("windows").then((all) => { l.vault = all?.find((x) => x.id === VAULT)?.url; if (l.vault && layer === l) hints(); });
    if (real) Object.assign(l, { type: (key) => use(key), pad: () => openKeyboard({ frame, value: text, kind, name, done }) });
    // One letter after the other, also when you press fast.
    let line = Promise.resolve();
    const use = (key) => {
      if (!Object.keys(key).length) return draw();
      if (done) { // our own box, for an address
        if (key.paste) { send("copied").then((t) => { if (layer !== l) return; text += String(t ?? "").replace(/\s+/g, " ").trim(); draw(); }); return; }
        if (key.type) text += key.type; else if (key.back) text = text.slice(0, -1); else if (key.done) { close(); return done(text); }
        return draw();
      }
      line = line.then(async () => {
        if (key.done && layer === l) close();
        const r = await (frame ? tell(frame, { ask: "write", key }) : write({ key }));
        if (key.done || layer !== l) return;
        if (!r) return close();
        text = r.value; kind = r.kind;
        draw();
      });
    };
    l.press = (b) => {
      if (b === "RT") { if (l.vault) { close(); send("show", { url: l.vault }); } }
      else if (real) { if (b === "A") use({ done: true }); else if (b === "B" || b === "menu") close(); }
      else if (["up", "down", "left", "right"].includes(b)) { k.move(b); draw(); }
      else if (b === "A") use(k.press());
      else if (b === "X") use({ back: true });
      else if (b === "Y") use({ type: " " });
      else if (b === "view") use({ paste: true });
      else if (b === "LB") use({ left: true });
      else if (b === "RB") use({ right: true });
      else if (b === "LT") { k.shift = !k.shift; draw(); }
      else if (b === "menu") use({ done: true });
      else if (b === "B") close();
    };
    layer?.gone?.();
    layer = l; share();
    draw(); hints();
  }
  function address() { openKeyboard({ kind: "url", name: "Search or type an address", done: (text) => { if (text.trim()) send("go", { text }); } }); }

  /** Y: go somewhere. In a tile with one website, that's the search of that site. */
  async function search() {
    if (!me.locked) return address();
    const box = P.find('input[type="search"],input[role="searchbox"],[role="search"] input,input[name*="search" i],input[placeholder*="search" i],input[placeholder*="zoek" i]').find(P.usable);
    if (box) { await choose(box, "up"); return press(); }
    const go = P.find('a[href],button,[role="button"]').find((b) => P.usable(b) && /^\W*(search|zoek(en)?)\b/i.test(P.label(b)));
    if (!go) return toast("This website shows no search here");
    await choose(go, "up");
    await click(go);
    await sleep(700);
    const now_ = P.focused();
    if (P.isText(now_)) { now = now_; write_(now_); } else { const b = P.find("input").find((e) => P.isText(e) && P.usable(e)); if (b) { await choose(b, "up"); await press(); } }
  }

  // ---- back
  async function back() {
    if (controls) { controls = 0; ring(false); return; }
    if (cursor) { cursor = null; show("dot", null); ring(!!now); return; }
    const box = P.popup(), x = P.closer(box);
    if (box || (x && P.site.close)) { if (x) await click(x); else if (me.real) await send("key", { key: "Escape" }); return; }
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      if (!(me.player && location.pathname.startsWith(me.player))) return;
    }
    const f = P.focused();
    if (P.isText(f)) f.blur();
    const url = location.href;
    if (history.length > 1) history.back();
    await sleep(900);
    // Still here? Then there was nothing to go back to.
    if (location.href === url && document.visibilityState === "visible") { if (await send("child")) send("tab", { close: true }); else toast(`This is the first page.\nHold ${name_("B")} to go back to OpenClient.`); }
  }

  // ---- one press
  async function act(b) {
    touched = Date.now();
    if (layer) return layer.press(b);
    const dirs = ["up", "down", "left", "right"];
    if (b === "menu") return mainMenu();
    if (b === "B") return back();
    state_ = await watch({ how: "look" });
    if (state_ && !controls && !cursor) {
      if (b === "A") { state_ = await watch({ how: "toggle" }); return; }
      if (b === "left" || b === "right") { toast(b === "left" ? "◀◀ 10 s" : "10 s ▶▶", 700); return void (state_ = await watch({ how: "seek", by: b === "left" ? -10 : 10 })); }
      if (b === "X") return toast([document.title, state_.of ? `${time(state_.at)} of ${time(state_.of)}` : ""].filter(Boolean).join("\n"), 4000);
      if (b === "Y") { if (state_.skip) await watch({ how: "skip" }); return; }
      if (b === "up" || b === "down") { controls = Date.now(); await watch({ how: "wake" }); await sleep(250); now = null; last = null; const f = P.watching() ? controlsFirst() : null; if (f) await choose(f, b); else { const g = largeFrame(); if (g) await choose(g, b); } return; }
    }
    if (controls) controls = Date.now();
    if (dirs.includes(b)) { if (cursor) { cursor = null; show("dot", null); } await move(b); return; }
    if (b === "A") {
      // With a real keyboard you can also go somewhere with Tab, or with a click.
      const f = mode === "keys" ? P.focused() : null;
      if (f && f !== now && f !== document.body && f.localName !== "iframe" && ok(f) && P.choices().includes(f)) { now = f; child = null; }
      if (cursor) return me.real ? void (await mouse("click", cursor.x, cursor.y)) : void document.elementFromPoint(cursor.x, cursor.y)?.click();
      if (!current() && !child) { const f = P.first(); if (f) await choose(f, "down"); return; }
      return press();
    }
    if (b === "X") { const r = await info(); if (r?.text) toast(r.text, 4000); return; }
    if (b === "Y") return search();
    if (b === "LB" || b === "RB") { if (!me.locked) send("tab", { step: b === "LB" ? -1 : 1 }); return; }
  }
  /** The buttons of a player are at the bottom. Start with play. */
  function controlsFirst() {
    const all = P.choices().filter((e) => !e.matches("video,iframe") && rect(e).top > innerHeight * 0.5 && !P.covered(e));
    return all.find((e) => /\b(play|pause|afspelen|pauze(ren)?)\b/i.test(P.label(e))) ?? all[0] ?? P.choices().find((e) => !e.matches("video,iframe")) ?? null;
  }
  async function run(b) {
    // Not two at the same time. The menu and the keyboard are quick, so those never wait.
    if (busy && !layer) return;
    const mine = !layer;
    if (mine) busy = true;
    try { await act(b); } catch (e) { console.debug("OpenClient:", e); } finally { if (mine) busy = false; }
    hints();
  }

  // ---- the controller itself
  const { soft } = OCButtons, read = () => OCButtons.read(navigator.getGamepads?.() ?? []);

  let was = null, held = {}, tick = 0, hover = 0, there = false;
  function loop(t) {
    requestAnimationFrame(loop);
    const dt = Math.min(50, t - tick); tick = t;
    if (!document.hasFocus()) { was = null; held = {}; keysDown.clear(); if (parts.hold) show("hold", null); return; }
    const p = read(), g = p ?? { down: new Set(), lx: 0, ly: 0, rx: 0, ry: 0 };
    // Buttons that were already down when this page opened don't count: that press was for the page before.
    if (!was || (p && !there)) { was ??= new Set(); for (const b of g.down) { was.add(b); held[b] = { at: Infinity }; } }
    there = !!p;
    const lx = soft(g.lx), ly = soft(g.ly), rx = soft(g.rx), ry = soft(g.ry);
    if (g.down.size || lx || ly || rx || ry) {
      pressed = Date.now();
      if (!pad()) { mode = "pad"; if (host?.isConnected) above(); if (!given && now) ring(true); if (layer?.kind === "typing") layer.pad(); hints(); }
    }
    // From here on, the keys of a real keyboard are the same as the buttons.
    if (keysDown.size) { if (!pad()) pressed = Date.now(); for (const b of keysDown.keys()) g.down.add(b); }
    for (const b of g.down) if (!was.has(b)) { held[b] = { at: t, next: t + 380 }; if (!given && (b === "RT" ? layer?.vault : b === "view" ? layer?.kind === "keyboard" : !["B", "menu", "L3", "R3"].includes(b))) run(b); }
    for (const b of g.down) {
      const h = held[b];
      if (!h) continue;
      if (!given && ["up", "down", "left", "right"].includes(b) && t > h.next) { h.next = t + 120; run(b); }
      // Backspace also repeats.
      if (!given && b === "X" && layer?.kind === "keyboard" && t > h.next) { h.next = t + 70; run(b); }
      if (b === "B" && !given && !h.used) {
        const share = (t - h.at - 300) / 900;
        if (share >= 1) { h.used = true; show("hold", null); toast("Closing…"); send("quit"); }
        else if (share > 0) {
          if (!parts.hold) show("hold", el("panel hold", "Back to OpenClient", el("bar", "", el(""))));
          parts.hold.querySelector(".bar div").style.width = `${share * 100}%`;
        }
      }
      if (b === "menu" && given && !h.used && t - h.at > 900) { h.used = true; given = false; share(); toast(pad() ? "You have the controller again" : "Your keys work here again"); woke = Date.now(); hints(); }
    }
    // B and the menu button work when you let go, because holding them does something else.
    for (const b of was) if (!g.down.has(b)) {
      const h = held[b];
      delete held[b];
      if (b === "B" && parts.hold) show("hold", null);
      if (!given && h && !h.used && (b === "menu" || (b === "B" && t - h.at < 600 && !leaving))) run(b);
      if (b === "B") leaving = false;
    }
    was = new Set(g.down);
    if (given || layer) return;
    if (lx || ly) {
      if (!cursor) { const r = now?.isConnected && !child ? rect(now) : null; cursor = r && r.top > 0 && r.bottom < innerHeight ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 }; show("dot", el("dot")); ring(false); hints(); }
      const speed = innerWidth * 0.0009 * dt;
      cursor.x = Math.min(innerWidth - 2, Math.max(1, cursor.x + lx * speed)); cursor.y = Math.min(innerHeight - 2, Math.max(1, cursor.y + ly * speed));
      parts.dot.style.cssText = `left:${cursor.x}px;top:${cursor.y}px`;
      if (me.real && t - hover > 40) { hover = t; mouse("move", cursor.x, cursor.y); }
    }
    if (rx || ry) {
      const p = cursor ?? (now?.isConnected ? (({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(rect(now)) : null) ?? { x: innerWidth / 2, y: innerHeight / 2 };
      const inPage = p.x > 0 && p.y > 0 && p.x < innerWidth && p.y < innerHeight ? p : { x: innerWidth / 2, y: innerHeight / 2 };
      const at = document.elementFromPoint(inPage.x, inPage.y);
      const dx = rx * dt * 1.6, dy = ry * dt * 1.6;
      if (me.real && at?.localName === "iframe") send("wheel", { ...spot(inPage.x, inPage.y), dx, dy });
      else { scroller(at).scrollBy(0, dy); if (Math.abs(rx) > 0.3) { const box = at && P.closest(at, (e) => e.scrollWidth > e.clientWidth + 20 && P.scrolls(e)); (box ?? document.scrollingElement)?.scrollBy(dx, 0); } }
    }
  }
  requestAnimationFrame(loop);

  // ---- a new page or a window in the page: start on its play button, so A again plays it
  let url = "", box = null, was_ = 0;
  async function settle(restore) {
    const start = Date.now(), old = restore ? await send("recall", { url: location.href }) : null;
    while (Date.now() - start < 7000) {
      await sleep(350);
      if (touched > start || url !== location.href) return;
      if (mode === "mouse" || layer || state_) continue;
      if (mode === "keys" && P.isText(P.focused())) return; // you're typing
      const back_ = old && P.find("a[href]").find((a) => a.getAttribute("href") === old && P.usable(a));
      const here = put && put === P.focused() && P.usable(put) ? put : null; // the website chose this box itself
      const to = here ?? back_ ?? (old && Date.now() - start < 4000 ? null : P.first(true));
      if (to) { await choose(to, "down"); return; }
    }
  }
  // Some pages refuse to open inside a frame, like after you paid somewhere. Firefox then says "Firefox Can't Open This Page",
  // and you're stuck. We ask first: opening a page again could do something twice.
  const asked = new Set();
  async function refused() {
    if (layer || !P.find("iframe").some((f) => { const r = rect(f); return P.usable(f) && r.width * r.height > 0.3 * innerWidth * innerHeight; })) return;
    const url = await send("refused");
    if (!url || asked.has(url) || layer) return;
    asked.add(url);
    openMenu("This page can't open here", [
      { title: "Open it on its own", note: new URL(url).host, go: () => send("open", { url }) },
      { title: "Load the whole page again", go: () => send("reload") },
      { title: "Leave it like this", note: "maybe it already worked", go() {} },
    ]);
  }

  hello.then(() => {
    if (me.real) setInterval(() => { if (document.visibilityState === "visible") refused(); }, 2500);
    // The icon for the taskbar. Websites have a few: the one for a phone's home screen is mostly large and looks best.
    if (me.locked) for (const ms of [500, 6000]) setTimeout(() => {
      const size = (l) => Math.max(0, ...(l.getAttribute("sizes") ?? "").split(/\s+/).map((s) => parseInt(s, 10) || 0)) + (/apple/.test(l.rel) ? 150 : 0);
      send("icon", { urls: [...document.querySelectorAll('link[rel~="icon"],link[rel^="apple-touch-icon"]')].filter((l) => !/mask/.test(l.rel)).sort((a, b) => size(b) - size(a)).map((l) => l.href) });
    }, document.readyState === "complete" ? ms : ms + 1500);
    setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      // Without the focus we don't get to hear your controller.
      if (!document.hasFocus()) send("focus");
      if (url !== location.href) { const fresh = !url; url = location.href; now = fresh ? now : null; child = null; controls = 0; settle(true); }
      const b = P.popup();
      if (b !== box) { box = b; if (mode !== "mouse") { above(); if (b) { now = null; last = null; settle(false); } } }
      if (mode === "mouse" && Date.now() - woke > 4500) return;
      if (Date.now() - was_ > 900) {
        was_ = Date.now();
        const before = !!state_;
        state_ = await watch({ how: "look" });
        if (state_ && !before && !controls) ring(false);
        if (controls) {
          if (!state_ || Date.now() - controls > 6000) { controls = 0; ring(false); } else { pressed = Date.now(); await watch({ how: "wake" }); }
        }
      }
      hints();
    }, 450);
  });
})();
