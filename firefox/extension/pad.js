"use strict";
// Listens to the controller and moves over the page. The outer page (frame 0) reads the buttons and draws the menu and
// the keyboard. Frames inside the page only do what the outer page asks them.
//
// Nothing here reacts to your mouse. As soon as you use a mouse or a real keyboard, everything disappears.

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

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ring { position: fixed; border: 3px solid #fff; border-radius: 8px; box-shadow: 0 0 0 3px #1a9fff, 0 0 22px 4px #1a9fff99; }
    .dot { position: fixed; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; border: 3px solid #fff; background: #1a9fffcc; box-shadow: 0 0 10px #000a; }
    .pill, .toast, .panel { position: fixed; color: #eef3f8; font: 600 16px/1.3 "Figtree", "Segoe UI", system-ui, sans-serif; background: #171d26f2; border: 1px solid #2e3947; }
    .pill { right: 24px; bottom: 20px; display: flex; gap: 18px; padding: 9px 16px; border-radius: 99px; }
    .toast { left: 50%; bottom: 90px; transform: translateX(-50%); max-width: 80vw; padding: 12px 22px; border-radius: 8px; text-align: center; white-space: pre-line; }
    b { display: inline-grid; place-items: center; min-width: 24px; height: 24px; margin-right: 7px; padding: 0 6px; border-radius: 99px; background: #eef3f8; color: #0b1017; font-size: 13px; }
    .panel { border-radius: 12px; box-shadow: 0 14px 60px #000b; }
    .menu { left: 40px; top: 50%; transform: translateY(-50%); width: min(460px, 86vw); max-height: 88vh; overflow: hidden; padding: 14px; }
    .menu h2 { margin: 6px 12px 10px; font-size: 21px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item { padding: 11px 14px; border-radius: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item small { color: #9aa9ba; font-weight: 400; margin-left: 8px; }
    .head { padding: 12px 14px 4px; color: #9aa9ba; font-size: 14px; }
    .on { background: #1a9fff; color: #fff; } .on small { color: #fff; }
    .keys { left: 50%; bottom: 76px; transform: translateX(-50%); width: min(880px, 94vw); padding: 16px; }
    .line { display: flex; gap: 7px; margin-top: 7px; }
    .key { flex: 1 1 0; padding: 11px 0; border-radius: 6px; background: #232c38; text-align: center; font-size: 19px; }
    .key.space { flex-grow: 4; } .key.done { flex-grow: 1.7; } .key.on { background: #1a9fff; }
    .field { min-height: 46px; padding: 10px 16px; border-radius: 6px; background: #0b1017; border: 1px solid #2e3947; font-size: 19px; font-weight: 400; overflow: hidden; white-space: pre; direction: ltr; }
    .field i { color: #9aa9ba; }
    .hold { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 320px; padding: 18px 22px; text-align: center; }
    .bar { height: 8px; margin-top: 12px; border-radius: 9px; background: #232c38; overflow: hidden; } .bar div { height: 100%; background: #1a9fff; }`;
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
        style.textContent = CSS;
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
  const above = () => { if (host?.isConnected) try { host.hidePopover(); host.showPopover(); } catch { /* fine */ } };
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
  const state = (e) => ({ value: e.value ?? e.innerText ?? "", kind: e.type === "password" ? "password" : ["url", "email"].includes(e.type) ? "url" : "text", name: P.label(e) || e.placeholder || e.name || "" });
  async function write({ key }) {
    // Some sites jump to the next box by themselves, like for a code from an e-mail.
    const f = P.focused(), e = P.isText(f) ? f : field;
    if (!e?.isConnected) return null;
    field = e;
    e.focus();
    if (key.type) {
      if (!document.execCommand("insertText", false, key.type) && "value" in e) { e.setRangeText(key.type, e.selectionStart ?? e.value.length, e.selectionEnd ?? e.value.length, "end"); e.dispatchEvent(new InputEvent("input", { bubbles: true, data: key.type, inputType: "insertText" })); }
    } else if (key.back) document.execCommand("delete");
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
      default: return isTop ? main(m, frame) : null;
    }
  }
  browser.runtime.onMessage.addListener((m) => (m?.ask ? answer(m) : undefined));

  // A real mouse or keyboard. Our own clicks look the same, but those only come right after a press on the controller.
  let mx = null, my = null, told = 0;
  const human = (e) => {
    if (!e.isTrusted) return;
    if (e.type === "mousemove") { const far = mx !== null && Math.abs(e.screenX - mx) + Math.abs(e.screenY - my) > 3; mx = e.screenX; my = e.screenY; if (!far) return; }
    if (Date.now() - told < 250) return;
    told = Date.now();
    toTop({ ask: "human" });
  };
  for (const k of ["mousemove", "mousedown", "keydown"]) addEventListener(k, human, { capture: true, passive: true });
  // Chose a text box with the cursor? The outer page decides if a controller did that.
  addEventListener("click", (e) => { const t = e.composedPath()[0]; if (e.isTrusted && t instanceof Element && P.isText(t)) toTop({ ask: "clicked" }).then((pad) => { if (pad && P.isText(P.focused())) write_(P.focused()); }); }, true);
  // The website itself went to a text box, like to your password after you chose your name. For other boxes only if that
  // comes from your press on this page: many sites start with the focus in their search box.
  addEventListener("focusin", (e) => {
    const t = e.composedPath()[0];
    if (passing || !(t instanceof Element) || !P.isText(t)) return;
    const secret = t.type === "password" || t.autocomplete === "one-time-code";
    if (!secret && performance.now() < 3000) return;
    put = t;
    setTimeout(async () => { if (P.focused() === t && (await toTop({ ask: "jumped", secret })) && P.focused() === t) { now = t; child = null; write_(t); } }, 250);
  }, true);
  // In a tile with one website, the shortcuts for the address bar do nothing.
  addEventListener("keydown", (e) => { if (me.locked && ((e.ctrlKey || e.metaKey) && ["l", "k", "o", "j", "e"].includes(e.key.toLowerCase()) || e.altKey && e.key.toLowerCase() === "d" || e.key === "F6")) { e.preventDefault(); e.stopPropagation(); } }, true);

  if (!isTop) return;

  // ---------------------------------------------------------------- the outer page: buttons, menu, keyboard

  let mode = "mouse", pressed = 0, layer = null, controls = 0, cursor = null, given = false, busy = false, touched = 0;
  let state_ = null; // of the video, from watch()
  const pad = () => mode === "pad";

  async function main(m, frame) {
    switch (m.ask) {
      case "human": if (Date.now() - pressed > 700) quiet(); return null;
      case "clicked": return pad() && Date.now() - pressed < 900 && !layer;
      case "jumped": return pad() && !layer && Date.now() - pressed < (m.secret ? 15000 : 2500);
      case "keyboard": openKeyboard({ frame: m.frame, ...m }); return null;
      case "pick": return new Promise((done) => openMenu(m.title, m.list.map((x, i) => ({ title: x.title, on: x.on, go: () => done(i) })), () => done(null)));
      default: return null;
    }
  }
  /** You used the mouse: everything goes away. */
  function quiet() {
    if (!pad()) return;
    mode = "mouse"; controls = 0; cursor = null;
    layer?.gone?.(); layer = null;
    ring(false);
    for (const k of ["dot", "pill", "panel", "hold", "toast"]) show(k, null);
  }
  let toastTimer = 0;
  function toast(text, ms = 2200) { show("toast", el("toast", text)); clearTimeout(toastTimer); toastTimer = setTimeout(() => show("toast", null), ms); }
  const time = (s) => { s = Math.floor(s); const p = (n) => String(n).padStart(2, "0"); return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };

  let hints_ = "";
  function hints() {
    if (!pad() || given) { hints_ = ""; return show("pill", null); }
    const list = layer?.kind === "keyboard" ? [["X", "Backspace"], ["Y", "Space"], ["LT", "Capitals"], ["☰", "Done"], ["B", "Close"]]
      : layer ? [["A", "Choose"], ["B", "Close"]]
      : state_ && !controls ? (state_.skip ? [["Y", state_.skip]] : state_.paused ? [["A", "Play"], ["X", "Info"], ["▲", "Controls"], ["B", "Back"]] : [])
      : [["A", cursor ? "Click" : "Choose"], ["X", "Info"], ["Y", me.locked ? "Search" : "Address"], ["☰", "Menu"], ["B", "Back"]];
    const key = JSON.stringify(list);
    if (key === hints_ && (parts.pill || !list.length)) return;
    hints_ = key;
    show("pill", list.length ? el("pill", "", ...list.map(([b, t]) => { const s = document.createElement("span"), k = document.createElement("b"); k.textContent = b; s.append(k, t); return s; })) : null);
  }

  // ---- menu
  function openMenu(title, items, gone) {
    const l = { kind: "menu", at: Math.max(0, items.findIndex((x) => x.on)), gone };
    if (items[l.at]?.head) l.at++;
    const draw = () => {
      const from = Math.max(0, Math.min(l.at - 5, items.length - 12));
      show("panel", el("panel menu", "", Object.assign(document.createElement("h2"), { textContent: title }), ...items.slice(from, from + 12).map((x, i) => {
        if (x.head) return el("head", x.head);
        const d = el(`item${from + i === l.at ? " on" : ""}`, x.title);
        if (x.note) d.append(Object.assign(document.createElement("small"), { textContent: x.note }));
        return d;
      })));
    };
    l.press = (b) => {
      if (b === "up" || b === "down") { const step = b === "up" ? -1 : 1; do l.at = (l.at + step + items.length) % items.length; while (items[l.at].head); draw(); }
      else if (b === "A") { const x = items[l.at]; if (x.stay) { x.go(); return; } l.gone = null; close(); x.go(); }
      else if (b === "B" || b === "menu") close();
    };
    layer?.gone?.();
    layer = l;
    draw(); hints();
  }
  function close() { const l = layer; layer = null; show("panel", null); l?.gone?.(); hints(); }

  async function mainMenu() {
    const { tabs = [], marks = [], mine = [] } = (await send("places")) ?? {};
    const zoom = (by) => async () => { const z = await send("zoom", { by }); if (z) toast(`${Math.round(z * 100)}%`); };
    const go = (url) => () => send("go", { text: url });
    openMenu(me.locked ? me.locked.name : "Menu", [
      { title: "Continue", go() {} },
      ...(me.locked ? [{ title: `Start of ${me.locked.name}`, go: () => send("home") }] : [{ title: "Address or search", go: address }, { title: "Start page", go: () => send("home") }]),
      { title: "Load this page again", go: () => send("reload") },
      { title: "Bigger", go: zoom(0.1), stay: true }, { title: "Smaller", go: zoom(-0.1), stay: true },
      { title: "Let the website use the controller", note: "for games", go: give },
      ...(me.locked ? [] : [
        { title: marks.some((b) => b.url === location.href) ? "Remove this bookmark" : "Bookmark this page", go: async () => toast((await send("mark")) ? "Bookmarked" : "Bookmark removed") },
        { title: "New tab", go: () => send("tab", { fresh: true }) }, { title: "Close this tab", go: () => send("tab", { close: true }) },
      ]),
      { title: "Close and go back to OpenClient", go: () => send("quit") },
      ...(tabs.length > 1 && !me.locked ? [{ head: "Tabs" }, ...tabs.filter((t) => !t.here).map((t) => ({ title: t.title, go: () => send("tab", { id: t.id }) }))] : []),
      ...(mine.length ? [{ head: "Your websites" }, ...mine.map((x) => ({ title: x.title, go: go(x.url) }))] : []),
      ...(marks.length ? [{ head: "Bookmarks" }, ...marks.map((x) => ({ title: x.title, go: go(x.url) }))] : []),
    ]);
  }
  function give() { given = true; ring(false); cursor = null; show("dot", null); hints(); toast("The website has the controller now.\nHold ☰ to take it back.", 4000); }

  // ---- keyboard
  function openKeyboard({ frame, value = "", kind = "text", name = "", done }) {
    const k = new OCKeyboard(kind), l = { kind: "keyboard" };
    let text = value;
    const draw = () => {
      const line = el("field", kind === "password" ? "•".repeat(text.length) : text.slice(-60));
      if (!text) line.append(Object.assign(document.createElement("i"), { textContent: name || "Type something" }));
      show("panel", el("panel keys", "", line, ...k.rows().map((r, y) => el("line", "", ...r.map((c, x) => el(`key ${k.wide(c) ? c : ""}${y === k.at[0] && x === k.at[1] ? " on" : ""}`, k.label(c)))))));
    };
    // One letter after the other, also when you press fast.
    let line = Promise.resolve();
    const use = (key) => {
      if (!Object.keys(key).length) return draw();
      if (done) { // our own box, for an address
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
      if (["up", "down", "left", "right"].includes(b)) { k.move(b); draw(); }
      else if (b === "A") use(k.press());
      else if (b === "X") use({ back: true });
      else if (b === "Y") use({ type: " " });
      else if (b === "LB") use({ left: true });
      else if (b === "RB") use({ right: true });
      else if (b === "LT") { k.shift = !k.shift; draw(); }
      else if (b === "menu") use({ done: true });
      else if (b === "B") close();
    };
    layer?.gone?.();
    layer = l;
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
    if (location.href === url && document.visibilityState === "visible") { if (await send("child")) send("tab", { close: true }); else toast("This is the first page.\nHold B to go back to OpenClient."); }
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
  const ORDER = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "view", "menu", "L3", "R3", "up", "down", "left", "right"];
  // On Linux, Firefox has X and Y the wrong way round for a Steam Deck and for controllers that use the Xbox driver
  // (tested with Firefox 153). The name of the controller starts with the maker's number: 28de is Valve.
  const swapped = (g) => /linux/i.test(navigator.platform) && /^28de-|X-Box/i.test(g.id ?? "");
  const SWAP = { X: "Y", Y: "X" };
  function read() {
    const down = new Set(), out = { down, lx: 0, ly: 0, rx: 0, ry: 0 };
    let any = false;
    for (const g of navigator.getGamepads?.() ?? []) {
      if (!g?.connected) continue;
      any = true;
      const on = (i) => g.buttons[i]?.pressed || g.buttons[i]?.value > 0.5, ax = (i) => g.axes[i] ?? 0;
      let s;
      if (g.mapping === "standard") { const other = swapped(g); ORDER.forEach((n, i) => { if (on(i)) down.add((other && SWAP[n]) || n); }); s = [ax(0), ax(1), ax(2), ax(3)]; }
      else { // Linux, for a controller that Firefox doesn't know: the order of an Xbox controller
        ["A", "B", "X", "Y", "LB", "RB", "view", "menu"].forEach((n, i) => { if (on(i)) down.add(n); });
        if (g.axes.length >= 8) { if (ax(2) > 0) down.add("LT"); if (ax(5) > 0) down.add("RT"); if (ax(6) < -0.5) down.add("left"); if (ax(6) > 0.5) down.add("right"); if (ax(7) < -0.5) down.add("up"); if (ax(7) > 0.5) down.add("down"); }
        s = [ax(0), ax(1), g.axes.length >= 8 ? ax(3) : 0, g.axes.length >= 8 ? ax(4) : 0];
      }
      ["lx", "ly", "rx", "ry"].forEach((k, i) => { if (Math.abs(s[i]) > Math.abs(out[k])) out[k] = s[i]; });
    }
    return any ? out : null;
  }
  const soft = (v) => (Math.abs(v) < 0.18 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.18) / 0.82) ** 1.8);

  let was = null, held = {}, tick = 0, hover = 0;
  function loop(t) {
    requestAnimationFrame(loop);
    const dt = Math.min(50, t - tick); tick = t;
    const g = document.hasFocus() ? read() : null;
    if (!g) { was = null; held = {}; if (parts.hold) show("hold", null); return; }
    // Buttons that were already down when this page opened don't count: that press was for the page before.
    if (!was) { was = new Set(g.down); for (const b of was) held[b] = { at: Infinity }; }
    const lx = soft(g.lx), ly = soft(g.ly), rx = soft(g.rx), ry = soft(g.ry);
    if (g.down.size || lx || ly || rx || ry) {
      pressed = Date.now();
      if (!pad()) { mode = "pad"; if (host?.isConnected) above(); if (!given && now) ring(true); hints(); }
    }
    for (const b of g.down) if (!was.has(b)) { held[b] = { at: t, next: t + 380 }; if (!given && !["B", "menu", "RT", "view", "L3", "R3"].includes(b)) run(b); }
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
      if (b === "menu" && given && !h.used && t - h.at > 900) { h.used = true; given = false; toast("You have the controller again"); hints(); }
    }
    // B and the menu button work when you let go, because holding them does something else.
    for (const b of was) if (!g.down.has(b)) {
      const h = held[b];
      delete held[b];
      if (b === "B" && parts.hold) show("hold", null);
      if (!given && h && !h.used && (b === "menu" || (b === "B" && t - h.at < 600))) run(b);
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
      if (!pad() || layer || state_) continue;
      const back_ = old && P.find("a[href]").find((a) => a.getAttribute("href") === old && P.usable(a));
      const here = put && put === P.focused() && P.usable(put) ? put : null; // the website chose this box itself
      const to = here ?? back_ ?? (old && Date.now() - start < 4000 ? null : P.first(true));
      if (to) { await choose(to, "down"); return; }
    }
  }
  hello.then(() => {
    setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      // Without the focus we don't get to hear your controller.
      if (!document.hasFocus()) send("focus");
      if (url !== location.href) { const fresh = !url; url = location.href; now = fresh ? now : null; child = null; controls = 0; settle(true); }
      const b = P.popup();
      if (b !== box) { box = b; if (pad()) { above(); if (b) { now = null; last = null; settle(false); } } }
      if (!pad()) return;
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
