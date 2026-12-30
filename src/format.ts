export function playtime(seconds: number): string {
  if (seconds < 60) return seconds ? "Less than a minute" : "Not played yet";
  if (seconds < 3600) { const m = Math.round(seconds / 60); return `${m} minute${m === 1 ? "" : "s"}`; }
  const h = seconds / 3600;
  return `${h < 100 ? h.toFixed(1).replace(".0", "") : Math.round(h)} hour${h < 1.05 ? "" : "s"}`;
}

export function when(time: number | null, now = Date.now()): string {
  if (!time) return "Never";
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time * 1000).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? `${days} days ago` : new Date(time * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** "Today 15:05, Steam Deck" */
export function latestSave(s: { time: number; device: string | null }, now = Date.now()): string {
  return `${when(s.time, now)} ${new Date(s.time * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}${s.device ? `, ${s.device}` : ""}`;
}

/** A name for a program, from its path. Many games just call theirs "game" or "start", so then the folder says more. */
export function programName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const clean = (s: string) => s.replace(/\.(exe|bat|cmd|sh|app|appimage|x86_64|x86|swf|iso|cue|img|bin|mdf)$/i, "").replace(/[-_ ](v?\d+(\.\d+)+|x64|x86_64|win64|win32|linux|setup|portable)\b.*$/i, "").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  let name = "";
  for (let i = parts.length - 1; i >= Math.max(parts.length - 4, 0); i--) {
    name = clean(parts[i]);
    if (name && !/^(game|start|run|launch|launcher|play|main|app|bin|x64|x86|win64|win32|binaries|build|release|client)$/i.test(name)) return name;
  }
  return clean(parts[parts.length - 1] ?? "");
}
