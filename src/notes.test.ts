import { expect, test } from "vitest";
import { readNotes } from "./notes";

const short = (t: string) => readNotes(t).map((l) => `${{ title: "#", item: "-".repeat(l.depth + 1), text: "=" }[l.kind]} ${l.text}`);

test("GitHub's own list of changes", () => {
  expect(short("## What's Changed\r\n* Fix the *map* by @ann in https://github.com/a/b/pull/12\r\n* **New:** `fast` mode ([#13](https://github.com/a/b/issues/13))\r\n\r\n**Full Changelog**: https://github.com/a/b/compare/v1...v2"))
    .toEqual(["# What's Changed", "- Fix the map by @ann in #12", "- New: fast mode (#13)"]);
});
test("lists in lists, numbers and ticks", () => {
  expect(short("- One\n  - Two\n    * Three\n1. Four\n- [x] Five\n-not a list")).toEqual(["- One", "-- Two", "--- Three", "- Four", "- Five", "= -not a list"]);
});
test("pictures, HTML and drawn lines go away, the words stay", () => {
  expect(short('<!-- hidden\nnote --><p align="center"><img src="x.png"></p>\n![shot](a.png)\n<details><summary>More</summary>\n\nA &amp; B<br>C\n</details>\n\n---\n> Quote\n```\nrun_me --now\n```'))
    .toEqual(["= More", "= A & B", "= C", "= Quote", "= run_me --now"]);
});
test("tables become lines", () => {
  expect(short("| System | File |\n|---|:---:|\n| Windows | [zip](https://x.org/a.zip) |")).toEqual(["= System · File", "= Windows · zip"]);
});
test("names with an underscore and small signs survive", () => {
  expect(short("Set my_long_name to 2 * 3 * 4, if a < b")).toEqual(["= Set my_long_name to 2 * 3 * 4, if a < b"]);
});
test("a title without anything below it is left out", () => {
  expect(short("# Game 2.0\n## Contributors\n## Fixes\n- One\n## Downloads\n")).toEqual(["# Game 2.0", "# Fixes", "- One"]);
  expect(readNotes("")).toEqual([]);
});
