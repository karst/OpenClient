"use strict";
// Works out what you can choose on a page, and which one is next when you press the D-pad. It runs in every frame of a page,
// because a video or a sign-in form is often a small page inside the page.

var OCPage = (() => {
  const CAN = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,video,iframe,[role="button"],[role="link"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="tab"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="slider"],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable="true"]';
  const TEXT = ["text", "search", "email", "password", "tel", "url", "number", ""];
  // In English and Dutch, because websites follow your language.
  const PLAY = /^\W*(play|resume|continue watching|watch( now| again)?|start watching|afspelen|hervat(ten)?|verder kijken|(nu )?kijken|kijk( nu| verder)?|bekijk( nu)?|start met kijken)\b/i;
  const CLOSE = /^\W*(close|dismiss|cancel|sluit(en)?|annule(er|ren)|×|✕|x)\W*$/i;
  const NEXT = /\b(next|volgende|scroll right|naar rechts|see more)\b/i, PREV = /\b(prev(ious)?|vorige|scroll left|naar links)\b/i;
  const SKIP = /\b(skip (intro|recap|credits|opening|ending|ad|ads)|next episode|volgende aflevering|(intro|samenvatting|recap|aftiteling|advertentie) overslaan)\b/i;

  const site = { row: "", next: "", prev: "", close: "", skip: "", also: "", tiles: [] };
  /** Boxes that keep a part of the page to themselves. A video player is often in one. */
  const shadow = (el) => el.openOrClosedShadowRoot ?? el.shadowRoot;

  function* everywhere(root = document) {
    yield root;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { const s = n.id === "openclient-pad" ? null : shadow(n); if (s) yield* everywhere(s); }
  }
  const find = (what, root = document) => { const out = []; for (const r of everywhere(root)) { try { out.push(...r.querySelectorAll(what)); } catch { /* a mistake in a site file */ } } return out; };
  const parent = (el) => el.assignedSlot ?? el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  const closest = (el, test) => { for (let e = el; e; e = parent(e)) if (test(e)) return e; return null; };
  const inside = (el, box) => !!closest(el, (e) => e === box);

  const wide = () => document.documentElement.clientWidth || innerWidth, high = () => innerHeight;
  const label = (el) => (el.getAttribute("aria-label") || el.innerText || el.title || el.getAttribute("alt") || el.querySelector?.("img[alt]")?.alt || "").replace(/\s+/g, " ").trim();
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width >= 4 && r.height >= 4 && (el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true); };
  const usable = (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true" && !el.closest("[inert]") && el.id !== "openclient-pad" && seen(el);

  /** A window inside the page, that keeps you there until you close it. */
  function popup() {
    const all = find('dialog[open],[aria-modal="true"]').filter((d) => seen(d) && (d.getAttribute("aria-modal") === "true" || d.matches(":modal")));
    return all.at(-1) ?? null;
  }
  function choices() {
    const box = popup();
    let all = find(CAN + (site.also ? `,${site.also}` : ""), box ?? document).filter(usable);
    if (box && !all.length) all = find(CAN).filter(usable);
    const set = new Set(all);
    // A link around a button of the same size is one thing for you.
    return all.filter((el) => {
      const r = el.getBoundingClientRect();
      for (let p = parent(el), i = 0; p && i < 6; p = parent(p), i++) {
        if (!set.has(p)) continue;
        const q = p.getBoundingClientRect();
        if (r.width * r.height > 0.8 * q.width * q.height) { if (p.matches("a[href],button")) return false; set.delete(p); }
      }
      return true;
    }).filter((el) => set.has(el));
  }

  /** Stays in place while the page scrolls, like a menu at the top. */
  const fixed = (el) => !!closest(el, (e) => /fixed|sticky/.test(getComputedStyle(e).position) && !(popup() && inside(popup(), e)));
  /** Is something else on top of it? */
  function covered(el) {
    const r = el.getBoundingClientRect(), W = wide(), H = high();
    const spots = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.7]].map(([a, b]) => [r.left + r.width * a, r.top + r.height * b]).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H);
    return spots.length > 0 && !spots.some(([x, y]) => {
      let hit = document.elementFromPoint(x, y);
      for (let s = hit && shadow(hit); s; s = hit && shadow(hit)) { const deeper = s.elementFromPoint(x, y); if (!deeper || deeper === hit) break; hit = deeper; }
      return hit && (inside(hit, el) || inside(el, hit) && hit.getBoundingClientRect().height < r.height * 1.6);
    });
  }

  /** The row of tiles that something is in: what the site file says, or else a box that scrolls sideways. */
  function row(el) {
    if (site.row) { const r = closest(el, (e) => e.matches(site.row)); if (r) return r; }
    return closest(el, (e) => e !== document.body && e !== document.documentElement && e.scrollWidth > e.clientWidth + 20 && e.clientWidth > 200 && /auto|scroll|hidden/.test(getComputedStyle(e).overflowX));
  }
  const scrolls = (box) => /auto|scroll/.test(getComputedStyle(box).overflowX);

  /** The nearest thing in that direction. `from` is a rectangle. */
  function next(dir, from, now, skip = new Set()) {
    const side = dir === "left" || dir === "right", W = wide(), H = high(), mine = now && row(now);
    let best = null, low = Infinity;
    const pinned = !!now && fixed(now);
    for (const el of choices()) {
      if (el === now || skip.has(el)) continue;
      const r = el.getBoundingClientRect();
      const mx = (r.left + r.right) / 2, my = (r.top + r.bottom) / 2;
      let gap, off;
      if (side) {
        if (dir === "right" ? !(mx > (from.left + from.right) / 2 + 2 && r.left >= from.left + 2) : !(mx < (from.left + from.right) / 2 - 2 && r.right <= from.right - 2)) continue;
        gap = Math.max(0, dir === "right" ? r.left - from.right : from.left - r.right);
        off = Math.max(0, r.top - from.bottom, from.top - r.bottom);
        if (off > 0 || Math.min(r.bottom, from.bottom) - Math.max(r.top, from.top) < Math.min(r.height, from.height) * 0.25) continue; // not next to it
        // Outside the screen? Only if it's in the same row, and that row can scroll.
        if ((mx < 0 || mx > W) && !(mine && scrolls(mine) && inside(el, mine))) continue;
        off = Math.abs(my - (from.top + from.bottom) / 2);
        gap += off * 0.3;
      } else {
        if (dir === "down" ? !(my > (from.top + from.bottom) / 2 + 2 && r.top >= from.top + 2) : !(my < (from.top + from.bottom) / 2 - 2 && r.bottom <= from.bottom - 2)) continue;
        gap = Math.max(0, dir === "down" ? r.top - from.bottom : from.top - r.bottom);
        if (mx < 0 || mx > W || gap > H * 1.2) continue;
        off = Math.max(0, r.left - from.right, from.left - r.right);
        gap += off * 0.2 + Math.abs(mx - (from.left + from.right) / 2) * 0.03; // the next line first, also when it is a bit to the side
        // The menu at the top is always near. It only counts when there's nothing else that way.
        if (!pinned && fixed(el)) gap += H * 2;
      }
      if (gap < low) { low = gap; best = el; }
    }
    // Tiles further on in the same row are out of sight until it scrolls.
    if (best && !(side && mine && scrolls(mine) && inside(best, mine)) && covered(best)) { skip.add(best); return skip.size > 40 ? null : next(dir, from, now, skip); }
    return best;
  }

  /** The arrow at the end of a row, for sites that show a few tiles at a time. */
  function arrow(el, dir) {
    const box = row(el) ?? closest(el, (e) => e.getBoundingClientRect().width > wide() * 0.7);
    if (!box) return null;
    const own = dir === "right" ? site.next : site.prev, word = dir === "right" ? NEXT : PREV;
    const around = parent(box) ?? box;
    return (own ? find(own, box).find((e) => e.getBoundingClientRect().width > 0) : null)
      ?? find('button,[role="button"]', around).find((b) => { const r = b.getBoundingClientRect(), t = box.getBoundingClientRect(); return word.test(label(b)) && r.width > 0 && r.top < t.bottom && r.bottom > t.top && b !== el && b.getAttribute("aria-disabled") !== "true" && !b.disabled; }) ?? null;
  }

  /** The best thing to start on. `play`: only the main play button. */
  function first(play = false) {
    const all = choices().filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < high() && r.right > 0 && r.left < wide() && !covered(el); });
    const big = all.find((el) => !el.matches("video,iframe") && PLAY.test(label(el)) && el.getBoundingClientRect().width < wide() * 0.7);
    if (big || play) return big ?? null;
    const free = all.filter((el) => !el.matches("iframe") && !fixed(el));
    return free.find((el) => isText(el)) ?? free.find((el) => el.getBoundingClientRect().width > 60) ?? all[0] ?? null;
  }

  const isText = (el) => !!el && ((el.localName === "input" && TEXT.includes((el.getAttribute("type") ?? "").toLowerCase())) || el.localName === "textarea" || el.isContentEditable) && !el.readOnly;
  const focused = () => { let a = document.activeElement; for (let s = a && shadow(a); s?.activeElement; s = shadow(a)) a = s.activeElement; return a; };

  /** The video you're watching: only if it fills most of the page. */
  function watching() {
    const full = document.fullscreenElement;
    const all = find("video").map((v) => ({ v, r: v.getBoundingClientRect() })).filter(({ v, r }) => r.width * r.height > 0 && v.readyState > 0);
    all.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
    const { v, r } = all[0] ?? {};
    if (!v || v.muted && v.loop) return null; // a moving picture behind a page
    const share = (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / (innerWidth * innerHeight);
    return (full && (inside(v, full) || full === v)) || share > 0.85 ? v : null;
  }
  const skipper = () => (site.skip ? find(site.skip).find(usable) : null) ?? find('button,a[href],[role="button"]').find((b) => SKIP.test(label(b)) && usable(b)) ?? null;
  const closer = (box) => (site.close ? find(site.close).find(usable) : null) ?? (box ? find('button,[role="button"],a[href]', box).find((b) => CLOSE.test(label(b)) && usable(b)) : null) ?? null;

  /** What a tile leads to, if the site file knows: { play, info }. */
  function tile(el) {
    for (const t of site.tiles) {
      const a = closest(el, (e) => e.matches(t.selector)) ?? (el.querySelector?.(t.selector) || null);
      const m = a && (a.getAttribute("href") ?? "").match(new RegExp(t.id));
      if (m) return Object.fromEntries(["play", "info"].filter((k) => t[k]).map((k) => [k, new URL(t[k].replace("$1", encodeURIComponent(m[1])), location.href).href]));
    }
    return null;
  }

  return { site, find, choices, next, first, row, arrow, scrolls, popup, closer, isText, focused, watching, skipper, tile, label, usable, inside, closest, fixed, covered, PLAY };
})();
