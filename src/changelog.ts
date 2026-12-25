// Reads a CHANGELOG.md: "## 2026-12-25" starts a day (or a version), and every "- " below it is one change.
export type Day = { title: string; changes: string[] };

/** Bold, code and links are shown as ordinary text. */
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").trim();

export function readChangelog(text: string): Day[] {
  const days: Day[] = [];
  let day: Day | undefined, open = false; // open = the next line may still belong to the last change
  for (const line of text.split(/\r?\n/)) {
    const title = /^##\s+(.+)/.exec(line), change = /^\s*[-*]\s+(.+)/.exec(line);
    if (title) {
      const name = plain(title[1]);
      // After merging two branches, a day can be in the file twice.
      day = days.find((d) => d.title === name);
      if (!day) days.push((day = { title: name, changes: [] }));
      open = false;
    } else if (change && day) { day.changes.push(plain(change[1])); open = true; }
    else if (open && day && /^\s+\S/.test(line)) day.changes[day.changes.length - 1] += ` ${plain(line)}`;
    else open = false;
  }
  return days.filter((d) => d.changes.length);
}

/** "2026-12-25" becomes "December 25, 2026", the way your system writes it. Anything else, like a version, stays as it is. */
export function dayTitle(title: string): string {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(title);
  return d ? new Date(+d[1], +d[2] - 1, +d[3]).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : title;
}
