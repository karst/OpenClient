import { expect, test } from "vitest";
import own from "../CHANGELOG.md?raw";
import { dayTitle, readChangelog } from "./changelog";

test("reads days and their changes", () => {
  const text = "# Changelog\r\n\r\nSome words.\r\n- not a change, there's no day yet\r\n\r\n## 2026-12-25\r\n\r\n- One\r\n- Two goes\r\n  on here\r\n\r\n  not this\r\n## v1.2\n* **Bold**, `code` and a [link](https://example.org)\n## Empty\n";
  expect(readChangelog(text)).toEqual([
    { title: "2026-12-25", changes: ["One", "Two goes on here"] },
    { title: "v1.2", changes: ["Bold, code and a link"] },
  ]);
  expect(readChangelog("")).toEqual([]);
});

test("a day that's in the file twice becomes one", () => {
  expect(readChangelog("## 2026-12-25\n- A\n## 2026-12-25\n- B\n")).toEqual([{ title: "2026-12-25", changes: ["A", "B"] }]);
});

test("a date is written out, a version isn't touched", () => {
  expect(dayTitle("2026-12-25")).toMatch(/25/);
  expect(dayTitle("2026-12-25")).not.toContain("2026-12-25");
  expect(dayTitle("v1.2")).toBe("v1.2");
});

test("OpenClient's own list is in order, newest first", () => {
  const days = readChangelog(own).map((d) => d.title);
  expect(days.length).toBeGreaterThan(3);
  for (const d of days) expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(days).toEqual([...days].sort().reverse());
});
