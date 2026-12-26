// Turns the text that a project writes with a release into simple lines, so every app looks the same here.
// Those texts are Markdown, often with links, pictures and bits of HTML in them. We only keep the words.
export type NoteLine = { kind: "title" | "item" | "text"; text: string; /** How deep a list item is, 0 to 3. */ depth: number };

const SIGNS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", "#39": "'" };

function words(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // pictures
    .replace(/\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1").replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1") // links
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1").replace(/<\/?[a-z][^<>]*>/gi, "")
    // A link to a change only says something as its number.
    .replace(/https?:\/\/\S+\/(?:pull|pulls|issues|merge_requests)\/(\d+)[^\s),]*/g, "#$1")
    .replace(/\*\*|__|~~|`/g, "").replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,:;!?])/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, "$1")
    .replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, n: string) => SIGNS[n])
    .replace(/\s+/g, " ").trim();
}

export function readNotes(text: string): NoteLine[] {
  const out: NoteLine[] = [];
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, "").replace(/<br\s*\/?>/gi, "\n").split(/\r?\n/)) {
    const line = raw.replace(/^(\s*>)+\s?/, "");
    // Lines that only draw something: --- under a title, the row under the head of a table, ``` around code.
    if (/^\s*([-*_=]\s*){3,}$/.test(line) || /^\s*\|?[\s:|-]*-[\s:|-]*\|[\s:|-]*$/.test(line) || /^\s*(```|~~~)/.test(line)) continue;
    if (/^\W*Full Changelog\W*https?:/i.test(line)) continue;
    const title = /^\s{0,3}#{1,6}\s+(.*?)\s*#*$/.exec(line), item = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    const row = /^\s*\|(.*)\|\s*$/.exec(line);
    const said = words(title ? title[1] : item ? item[2] : row ? row[1].split("|").map((c) => c.trim()).filter(Boolean).join(" · ") : line);
    if (!said) continue;
    out.push(title ? { kind: "title", text: said, depth: 0 } : item ? { kind: "item", text: said, depth: Math.min(3, Math.floor(item[1].replace(/\t/g, "  ").length / 2)) } : { kind: "text", text: said, depth: 0 });
  }
  // A title with nothing below it, like one above a row of pictures.
  return out.filter((l, i) => l.kind !== "title" || (out[i + 1] && out[i + 1].kind !== "title") || (i === 0 && out.length > 1));
}
