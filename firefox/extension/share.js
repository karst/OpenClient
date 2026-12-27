"use strict";
// The same bookmarks and settings of extensions on all your computers.
//
// Every computer writes its own file in OpenClient/shared, with everything it knows: { key: { v: value, at: time } }.
// OpenClient's backup brings the files to your other computers. The newest change of each thing wins, and because nobody
// writes in another computer's file, two computers can't lose each other's changes.
//
// What stays out on purpose: cookies and passwords. A copy of a cookie is as good as being signed in, so those never leave
// this computer. Settings with a name like "token" stay here too, and so does everything of a password manager.
// `var`, so background.js can use it. This part only thinks, so it can be tested without Firefox.

var OCShare = (() => {
  const NEVER = ["{446900e4-71c2-419f-a6a7-df9c091e268b}"]; // Bitwarden
  const SECRET = /token|passw|secret|cookie|session|credential|api.?key|auth/i;
  const same = (a, b) => text(a) === text(b);
  /** As text, with the names in a fixed order. */
  const text = (x) => JSON.stringify(x ?? null, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && text(a.v) > text(b.v));
  /** "mark <address>" or "set <extension> <name>" -> which part it belongs to. */
  const part = (key) => (key.startsWith("mark ") ? "marks" : key.split(" ")[1]);

  /** What there is now in Firefox, as one list. */
  function collect(marks, settings) {
    const out = {};
    for (const { url, title } of marks) if (/^https?:/.test(url)) out[`mark ${url}`] = { title };
    for (const [id, all] of Object.entries(settings)) if (!NEVER.includes(id)) for (const [k, v] of Object.entries(all)) if (!SECRET.test(k)) out[`set ${id} ${k}`] = v;
    return out;
  }
  /**
   * `mine`: { known: [parts], items } from the last time. `others`: the items of your other computers. `here`: collect().
   * `parts`: what this Firefox has: "marks" and the extensions. Gives back the new `mine`, and what has to change in Firefox.
   */
  function merge(mine, others, here, parts, now) {
    const items = { ...mine.items }, known = new Set((mine.known ?? []).filter((p) => parts.includes(p))), todo = [];
    const theirs = {};
    for (const o of others) for (const [k, x] of Object.entries(o ?? {})) if (x && typeof x.at === "number" && newer(x, theirs[k])) theirs[k] = x;
    for (const key of new Set([...Object.keys(items), ...Object.keys(here)])) {
      const p = part(key);
      if (!parts.includes(p)) continue;
      if (known.has(p)) { if (!same(here[key], items[key]?.v)) items[key] = { v: here[key] ?? null, at: now }; } // you changed it here
      // New on this computer? Then these are only the first settings, so your other computers go first.
      else if (key in here && !items[key]) items[key] = { v: here[key], at: Object.keys(theirs).some((k) => part(k) === p) ? 1 : now };
    }
    for (const [key, x] of Object.entries(theirs)) if (newer(x, items[key])) items[key] = { v: x.v ?? null, at: x.at };
    for (const [key, x] of Object.entries(items)) if (parts.includes(part(key)) && !same(here[key], x.v)) todo.push({ key, value: x.v });
    // Remember that something was removed for half a year. After that every computer has heard it.
    for (const [key, x] of Object.entries(items)) if (x.v === null && x.at < now - 180 * 86400000) delete items[key];
    return { mine: { known: [...parts], items }, todo };
  }
  return { collect, merge, same, NEVER };
})();
