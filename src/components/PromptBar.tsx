import type { Action, Mode } from "../input/input";

const GLYPHS: Record<string, [keyboard: string, xbox: string, playstation: string]> = {
  menu: ["F1", "☰", "OPTIONS"], filter: ["F2", "RB", "R1"], sort: ["F3", "⧉", "CREATE"], art: ["F4", "RT", "R2"],
  options: ["F6", "X", "□"], search: ["F7", "Y", "△"], select: ["Enter", "A", "✕"], back: ["Esc", "B", "○"],
};

/** The key or button for something, on the kind of controller you use. */
export const Glyph = ({ name, mode }: { name: string; mode: Mode }) => (
  <kbd aria-hidden className="grid h-6 min-w-6 place-items-center rounded-full bg-ink px-1.5 font-sans text-xs font-extrabold text-bg">{GLYPHS[name][mode === "keyboard" ? 0 : mode === "xbox" ? 1 : 2]}</kbd>
);

export function PromptBar({ mode, sort, back, onAction, onSelect }: { mode: Mode; sort: string; back: string; onAction: (a: Action) => void; onSelect: () => void }) {
  const item = (key: string, label: string, run: () => void) => (
    // Not a D-pad stop (no data-f): these are reminders you can also click.
    <button key={key} type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={run} className="flex items-center gap-2 text-sm font-semibold hover:text-white">
      <Glyph name={key} mode={mode} />{label}
    </button>
  );
  const act = (a: Action) => () => onAction(a);
  return (
    <footer className="flex items-center gap-6 bg-[#070b10] px-8 py-2.5 text-dim">
      {item("menu", "MENU", act("menu"))}
      <span className="flex-1" />
      {item("filter", "FILTER", act("filter"))}
      {item("sort", `SORT: ${sort.toUpperCase()}`, act("sort"))}
      {item("art", "SGDB", act("art"))}
      {item("options", "OPTIONS", act("options"))}
      {item("select", "SELECT", onSelect)}
      {item("back", back, act("back"))}
    </footer>
  );
}
