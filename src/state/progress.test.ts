import { describe as group, expect, it } from "vitest";
import { describe, follow } from "./progress";

const p = (done: number, stage = "Downloading") => ({ stage, done, total: 4e9 });
group("progress", () => {
  it("says how much, how fast and how long", () => {
    let a = follow(undefined, p(1e9), 0); // went on where it stopped before
    expect(describe(a, 0)).toEqual(["1000 MB of 4.0 GB", "25%"]);
    a = follow(a, p(2e9), 100_000);
    expect(describe(a, 100_000)).toEqual(["2.0 GB of 4.0 GB", "50%", "10 MB per second", "about 3 minutes left"]);
    expect(describe(follow(a, p(4e9), 300_000), 300_000)).toEqual(["4.0 GB of 4.0 GB", "100%"]);
  });
  it("only has a percentage for a job of a program", () => {
    const job = (done: number) => ({ stage: "Building", done, total: 1000, share: true });
    const a = follow(undefined, job(250), 0);
    expect(describe(a, 5_000)).toEqual(["25%"]);
    expect(describe(follow(a, job(500), 300_000), 300_000)).toEqual(["50%", "about 10 minutes left"]);
  });
  it("starts counting again for something new", () => {
    const a = follow(follow(undefined, p(1e9), 0), p(1e6, "Unpacking"), 50_000);
    expect(a.since).toBe(50_000);
    expect(describe({ stage: "Working", done: 0, total: 0 }, 5)).toEqual([]);
  });
});
