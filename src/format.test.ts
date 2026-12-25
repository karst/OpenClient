import { expect, test } from "vitest";
import { latestSave, playtime, programName, when } from "./format";

test("play time reads naturally", () => {
  expect([0, 30, 60, 1800, 3600, 5400, 36000, 720000].map(playtime)).toEqual(["Not played yet", "Less than a minute", "1 minute", "30 minutes", "1 hour", "1.5 hours", "10 hours", "200 hours"]);
});
test("last played counts calendar days", () => {
  const now = new Date(2026, 11, 22, 1, 0).getTime();
  expect(when(null, now)).toBe("Never");
  expect(when(now / 1000 - 60, now)).toBe("Today");
  expect(when(now / 1000 - 7200, now)).toBe("Yesterday");
});

test("the latest save says when and where", () => {
  const now = new Date(2026, 11, 25, 15, 30).getTime(), time = new Date(2026, 11, 24, 21, 5).getTime() / 1000;
  expect(latestSave({ time, device: "Steam Deck" }, now)).toMatch(/^Yesterday 0?9:05.*, Steam Deck$|^Yesterday 21:05, Steam Deck$/);
  expect(latestSave({ time, device: null }, now)).not.toContain(",");
});

test("a name for a program of your own", () => {
  const all = { "C:\\Games\\Space Trip\\game.exe": "Space Trip", "D:\\Old\\HalfMoon\\Binaries\\Win64\\start.exe": "Half Moon", "/home/me/Apps/My_Tool-1.2.3-x86_64.AppImage": "My Tool", "/Applications/Paint.app": "Paint", "/opt/game": "opt" };
  for (const [path, name] of Object.entries(all)) expect(programName(path)).toBe(name);
});
