"use strict";
// Which buttons of the controller are down, with the same names for every controller.
var OCButtons = (() => {
  const ORDER = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "view", "menu", "L3", "R3", "up", "down", "left", "right"];
  // On Linux, Firefox has X and Y the wrong way round for a Steam Deck and for controllers that use the Xbox driver
  // (tested with Firefox 153). The name of the controller starts with the maker's number: 28de is Valve.
  const swapped = (g) => linux && /^28de-|X-Box/i.test(g.id ?? "");
  const linux = /linux/i.test(typeof navigator === "undefined" ? Services.appinfo.OS : navigator.platform); // api/window.js has no "navigator"
  const SWAP = { X: "Y", Y: "X" };
  function read(pads) {
    const down = new Set(), out = { down, lx: 0, ly: 0, rx: 0, ry: 0 };
    let any = false;
    for (const g of pads) {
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
  return { read, soft };
})();
