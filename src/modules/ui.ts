// Modules describe their screens as data. Nothing they send is trusted: this file keeps only
// what we know how to draw and drops the rest.
export type Block =
  | { type: "heading" | "text"; text: string }
  | { type: "button"; id: string; label: string }
  | { type: "toggle"; id: string; label: string; value: boolean }
  | { type: "progress"; label: string; value: number }
  | { type: "list"; id: string; items: { id: string; title: string; subtitle: string; action: string; more: { id: string; label: string }[] }[] }
  | { type: "input"; id: string; label: string; value: string }
  | { type: "select"; id: string; label: string; value: string; options: { id: string; title: string }[] };
export type ModuleUi = { badge: string; actions: { id: string; label: string }[]; tabs: { id: string; title: string; blocks: Block[] }[] };

const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object").slice(0, max) : []);

function block(b: Record<string, unknown>): Block | null {
  const id = text(b.id), label = text(b.label);
  switch (b.type) {
    case "heading": case "text": return { type: b.type, text: text(b.text, 2000) };
    case "button": return id ? { type: "button", id, label } : null;
    case "toggle": return id ? { type: "toggle", id, label, value: b.value === true } : null;
    case "progress": return { type: "progress", label, value: Math.min(1, Math.max(0, Number(b.value) || 0)) };
    case "list": return id ? {
      type: "list", id,
      items: list(b.items, 500).map((x) => ({ id: text(x.id, 500), title: text(x.title), subtitle: text(x.subtitle), action: text(x.action, 30),
        more: list(x.more, 3).map((m) => ({ id: text(m.id), label: text(m.label, 30) })).filter((m) => m.id && m.label) })),
    } : null;
    case "input": return id ? { type: "input", id, label, value: text(b.value) } : null;
    case "select": return id ? { type: "select", id, label, value: text(b.value, 500), options: list(b.options, 500).map((o) => ({ id: text(o.id, 500), title: text(o.title) })) } : null;
    default: return null;
  }
}

export function cleanUi(raw: unknown): ModuleUi {
  const u = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    badge: text(u.badge, 20),
    actions: list(u.actions, 3).map((a) => ({ id: text(a.id), label: text(a.label, 30) })).filter((a) => a.id && a.label),
    tabs: list(u.tabs, 4).map((t) => ({
      id: text(t.id), title: text(t.title, 30),
      blocks: list(t.blocks, 100).map(block).filter((b): b is Block => b !== null),
    })).filter((t) => t.id && t.title),
  };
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
