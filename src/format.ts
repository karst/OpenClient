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
