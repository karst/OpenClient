"use strict";
// The keyboard on the screen. It only knows its own keys: pad.js moves over it, and page.js puts the letters in the page.
// `var`, because the scripts of an extension share these names with each other, and never with the website.

var OCKeyboard = (() => {
  const PAGES = {
    abc: ["1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm,.-"],
    sym: ["!?@#$%&*()", "+=/\\_:;\"~^", "[]{}<>|`€£", "éèëêïöüçñß"],
  };
  const WIDE = { shift: "⇧", sym: "#+=", space: "Space", left: "◀", right: "▶", back: "⌫", done: "Done", com: ".com", paste: "Paste" };

  return class {
    /** `kind`: "url" also has .com, "password" hides what you typed. */
    constructor(kind = "text") { this.kind = kind; this.page = "abc"; this.shift = false; this.at = [1, 0]; }
    rows() {
      const letters = PAGES[this.page].map((r) => [...r].map((c) => (this.shift ? c.toUpperCase() : c)));
      return [...letters, ["shift", "sym", ...(this.kind === "url" ? ["com"] : []), "space", "paste", "left", "right", "back", "done"]];
    }
    get key() { return this.rows()[this.at[0]][this.at[1]]; }
    move(dir) {
      const rows = this.rows();
      let [r, c] = this.at;
      if (dir === "left" || dir === "right") c = (c + (dir === "left" ? -1 : 1) + rows[r].length) % rows[r].length;
      else {
        // The last row has wider keys, so go to the one that is at about the same place.
        const share = (c + 0.5) / rows[r].length;
        r = (r + (dir === "up" ? -1 : 1) + rows.length) % rows.length;
        c = Math.min(rows[r].length - 1, Math.floor(share * rows[r].length));
      }
      this.at = [r, c];
    }
    /** What a press means: { type: "text" } or { back: true } and so on. */
    press(key = this.key) {
      if (key === "shift") { this.shift = !this.shift; return {}; }
      if (key === "sym") { this.page = this.page === "abc" ? "sym" : "abc"; return {}; }
      if (key === "space") return { type: " " };
      if (key === "com") return { type: ".com" };
      if (key in WIDE) return { [key]: true };
      this.shift = false;
      return { type: key };
    }
    label(key) { return key === "sym" && this.page === "sym" ? "abc" : WIDE[key] ?? key; }
    wide(key) { return key in WIDE; }
  };
})();
