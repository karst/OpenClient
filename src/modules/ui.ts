// Modules describe their screens as data. Nothing they send is trusted: this file keeps only
// what we know how to draw and drops the rest.
export type Block =
  | { type: "heading" | "text"; text: string }
  /** `back`: the B button and Esc press this one, instead of closing the window. */
  | { type: "button"; back: boolean; id: string; label: string; main: boolean; confirm: string }
  | { type: "toggle"; id: string; label: string; value: boolean }
  | { type: "progress"; label: string; value: number }
  /** A line with a chevron. The module sends what's in it as the next blocks, but only while it's open. `inside`: a smaller one in the one above. */
  | { type: "drawer"; id: string; item: string; label: string; note: string; open: boolean; inside: boolean }
  /** `total`: a long list, with only the lines close to your screen in `items`, starting at line `from`. null = these are all of them. */
  | { type: "list"; id: string; items: Item[]; total: number | null; from: number; what: string }
  | { type: "images"; id: string; items: Shot[] }
  | { type: "editor"; id: string; label: string; value: string; save: string }
  | { type: "log"; text: string }
  /** Small pictures next to each other, like a team. `columns` 0: as many as fit. Without an id a place is empty. `wrap`: boxes to switch on and off, with room for a longer name. */
  | { type: "tiles"; id: string; columns: number; items: { id: string; title: string; subtitle: string; badge: string; bad: boolean; on: boolean; image: Picture; hint: Hint }[]; wrap: boolean }
  /** A few numbers in one row. All of them come back at once. */
  | { type: "numbers"; id: string; label: string; min: number; max: number; items: { label: string; value: number }[] }
  | { type: "secret"; id: string }
  /** Colors in a row, like a palette. Choose one to change it. */
  | { type: "colors"; id: string; label: string; items: string[] }
  /** Tabs inside a tab. You choose one, and the module draws what goes with it. */
  | { type: "tabs"; id: string; value: string; options: { id: string; title: string }[] }
  | { type: "input"; id: string; label: string; value: string }
  | { type: "select"; id: string; label: string; value: string; options: { id: string; title: string }[] };
/** A picture in one of the module's folders, on a site it may use, or a PNG that it made itself (base64). */
export type Picture = { root: string; path: string } | { url: string } | { data: string } | null;
/** Shows next to a box while you're on it. `warn` is in red. The picture only loads when you stay there for a moment. */
export type Hint = { text: string; warn: string; image: Picture } | null;
/** `confirm`: ask this first, for things that can't be undone. */
type More = { id: string; label: string; confirm: string };
/** `full`: a larger version, for when you open the picture. */
export type Shot = { id: string; title: string; image: Picture; full: Picture; more: More[] };
/** `open`: a chevron that opens and closes `details` below the line. null = no chevron. */
export type Item = { id: string; title: string; subtitle: string; action: string; more: More[]; image: Picture; on: boolean | null; onLabel: string; open: boolean | null; details: { text: string; images: Shot[] } };
type Tab = { id: string; title: string; blocks: Block[] };
/** `title`: the module shows one thing inside its app, like an instance. Its tabs then fill the window. */
export type ModuleUi = { title: string; tiles: Record<string, Tab[]>; badge: string; actions: { id: string; label: string }[]; tabs: Tab[] };

const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object").slice(0, max) : []);

const more = (v: unknown): More[] => list(v, 4).map((m) => ({ id: text(m.id), label: text(m.label, 30), confirm: text(m.confirm, 400) })).filter((m) => m.id && m.label);
function picture(v: unknown): Picture {
  const p = v as Record<string, unknown> | null;
  if (!p || typeof p !== "object") return null;
  if (typeof p.data === "string") return p.data.length < 12_000_000 && /^[A-Za-z0-9+/]+=*$/.test(p.data) ? { data: p.data } : null;
  if (typeof p.url === "string") return { url: text(p.url, 1000) };
  return typeof p.root === "string" && typeof p.path === "string" ? { root: text(p.root), path: text(p.path, 1000) } : null;
}

const shots = (v: unknown, max: number): Shot[] => list(v, max).map((x) => ({ id: text(x.id, 500), title: text(x.title), image: picture(x.image), full: picture(x.full), more: more(x.more) }));
function details(v: unknown): Item["details"] {
  const d = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { text: text(d.text, 2000), images: shots(d.images, 30) };
}

function hint(v: unknown): Hint {
  if (!v || typeof v !== "object") return null;
  const h = v as Record<string, unknown>, out = { text: text(h.text, 600), warn: text(h.warn, 400), image: picture(h.image) };
  return out.text || out.warn || out.image ? out : null;
}

const count = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, max) : null);
function block(b: Record<string, unknown>): Block | null {
  const id = text(b.id), label = text(b.label);
  switch (b.type) {
    case "heading": case "text": return { type: b.type, text: text(b.text, 2000) };
    case "button": return id ? { type: "button", id, label, main: b.main === true, back: b.back === true, confirm: text(b.confirm, 400) } : null;
    case "toggle": return id ? { type: "toggle", id, label, value: b.value === true } : null;
    case "drawer": return id ? { type: "drawer", id, item: text(b.item, 500), label, note: text(b.note, 60), open: b.open === true, inside: b.inside === true } : null;
    case "progress": return { type: "progress", label, value: Math.min(1, Math.max(0, Number(b.value) || 0)) };
    case "list": return id ? {
      type: "list", id, total: count(b.total, 200_000), from: count(b.from, 200_000) ?? 0, what: text(b.what, 1000),
      items: list(b.items, 500).map((x) => ({ id: text(x.id, 500), title: text(x.title), subtitle: text(x.subtitle), action: text(x.action, 30), more: more(x.more),
        image: picture(x.image), on: typeof x.on === "boolean" ? x.on : null, onLabel: text(x.onLabel, 40), open: typeof x.open === "boolean" ? x.open : null, details: details(x.details) })),
    } : null;
    case "input": return id ? { type: "input", id, label, value: text(b.value) } : null;
    case "select": return id ? { type: "select", id, label, value: text(b.value, 500), options: list(b.options, 4000).map((o) => ({ id: text(o.id, 500), title: text(o.title) })) } : null;
    case "tabs": return id ? { type: "tabs", id, value: text(b.value, 500), options: list(b.options, 20).map((o) => ({ id: text(o.id, 500), title: text(o.title, 40) })) } : null;
    case "images": return id ? { type: "images", id, items: shots(b.items, 200) } : null;
    case "editor": return id ? { type: "editor", id, label, value: text(b.value, 100_000), save: text(b.save, 30) } : null;
    case "tiles": return id ? { type: "tiles", id, wrap: b.wrap === true, columns: Math.min(12, Math.max(0, Math.round(Number(b.columns)) || 0)), items: list(b.items, 100).map((x) => ({ id: text(x.id), title: text(x.title), subtitle: text(x.subtitle), badge: text(x.badge, 4), bad: x.bad === true, on: x.on === true, image: picture(x.image), hint: hint(x.hint) })) } : null;
    case "numbers": return id ? { type: "numbers", id, label, min: Number(b.min) || 0, max: Number(b.max) || 0, items: list(b.items, 8).map((x) => ({ label: text(x.label, 20), value: Number(x.value) || 0 })) } : null;
    case "log": return { type: "log", text: text(b.text, 1_000_000) };
    case "colors": return id ? { type: "colors", id, label, items: (Array.isArray(b.items) ? b.items : []).slice(0, 64).map((c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : "#000000")) } : null;
    case "secret": return id ? { type: "secret", id } : null;
    default: return null;
  }
}

const tabs = (v: unknown): Tab[] => list(v, 14).map((t) => ({
  id: text(t.id), title: text(t.title, 30),
  blocks: list(t.blocks, 500).map(block).filter((b): b is Block => b !== null),
})).filter((t) => t.id && t.title);

export function cleanUi(raw: unknown): ModuleUi {
  const u = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    badge: text(u.badge, 20), title: text(u.title, 80),
    actions: list(u.actions, 3).map((a) => ({ id: text(a.id), label: text(a.label, 30) })).filter((a) => a.id && a.label),
    tabs: tabs(u.tabs),
    // Screens for the module's own tiles on the main page
    tiles: Object.fromEntries(Object.entries((u.tiles && typeof u.tiles === "object" ? u.tiles : {}) as object).slice(0, 20).map(([k, v]) => [k, tabs(v)])),
  };
}

/**
 * What the B button presses in a module's screens, or null to close the window.
 * First the back button on the tab that you see. Is one thing open, like an instance? Then the one on its first tab.
 */
export function backFrom(tabs: Tab[], here: string, inside: boolean): { id: string; tab: string } | null {
  const seen = tabs.find((t) => `m:${t.id}` === here);
  for (const t of [seen, inside ? tabs[0] : undefined]) {
    const b = t?.blocks.find((x) => x.type === "button" && x.back);
    if (t && b?.type === "button") return { id: b.id, tab: `m:${t.id}` };
  }
  return null;
}

/** One field of a settings_schema (a small part of the JSON Schema standard). */
export type Field = { key: string; title: string; description: string; type: "string" | "boolean" | "number"; options: string[]; fallback: unknown };

export function fields(schema: unknown): Field[] {
  const props = (schema as { properties?: unknown } | null)?.properties;
  if (!props || typeof props !== "object") return [];
  return Object.entries(props as Record<string, Record<string, unknown>>).slice(0, 50).flatMap(([key, p]) => {
    const type = p?.type === "integer" ? "number" : p?.type;
    if (type !== "string" && type !== "boolean" && type !== "number") return [];
    return [{ key, type, title: text(p.title) || key, description: text(p.description, 400), options: Array.isArray(p.enum) ? p.enum.map((x) => text(x)) : [], fallback: p.default }];
  });
}
