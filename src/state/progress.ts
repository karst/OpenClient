// The words that go with a progress bar: how much is done, how fast, and how long it still takes.
export type Progress = {
  stage: string; done: number; total: number;
  /** What it's working on right now, like the name of a file. */
  note?: string;
  /** `done` is just a part of `total`, and not a number of bytes. */
  share?: boolean;
  /** When this stage began, and how much was already done then. That's how we know the speed. */
  since?: number; from?: number;
};

/** Remembers when a stage began. A new stage, or going back to the start, counts from now. */
export function follow(before: Progress | undefined, p: Progress, now: number): Progress {
  const same = before?.since !== undefined && before.stage === p.stage && before.total === p.total && p.done >= before.done;
  return { ...p, since: same ? before.since : now, from: same ? before.from : p.done };
}

export const size = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.ceil(n / 1e3)} kB`);

function time(s: number) {
  if (s < 10) return "a few seconds left";
  if (s < 55) return `about ${Math.ceil(s / 10) * 10} seconds left`;
  const m = Math.round(s / 60);
  if (m < 60) return `about ${Math.max(1, m)} minute${m > 1 ? "s" : ""} left`;
  const h = Math.round(s / 3600);
  return `about ${h} hour${h > 1 ? "s" : ""} left`;
}

/** "1.2 GB of 4.0 GB", "30%", "12 MB per second", "about 4 minutes left" */
export function describe(p: Progress, now: number): string[] {
  if (!p.total) return [];
  const out = [`${size(p.done)} of ${size(p.total)}`, `${Math.floor((p.done / p.total) * 100)}%`];
  if (p.share) out.shift();
  const seconds = (now - (p.since ?? now)) / 1000, speed = (p.done - (p.from ?? 0)) / seconds;
  // The first moments say little about the rest.
  if (seconds >= (p.share ? 20 : 3) && speed > 0 && p.done < p.total) out.push(...(p.share ? [] : [`${size(speed)} per second`]), time((p.total - p.done) / speed));
  return out;
}
