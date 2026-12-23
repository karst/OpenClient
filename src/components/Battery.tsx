// The battery at the top right, on a Steam Deck, laptop or other handheld. Other computers don't show it.
import { useEffect, useState } from "react";
import { api, type Battery as Info } from "../api";

export function Battery() {
  const [now, setNow] = useState<Info | null>(null);
  useEffect(() => {
    const look = () => void api.battery().then(setNow, () => {});
    look();
    const timer = setInterval(look, 10_000);
    return () => clearInterval(timer);
  }, []);
  if (!now) return null;
  const { percent, charging } = now;
  const color = charging ? "text-play" : percent <= 10 ? "text-bad" : percent <= 20 ? "text-warn" : "";
  const text = `Battery ${percent}%${charging ? ", charging" : ""}`;
  return (
    <span role="img" aria-label={text} title={text} className="flex shrink-0 items-center gap-1.5 pl-1 text-sm font-semibold tabular-nums">
      {percent}%
      <svg viewBox="0 0 28 16" className={`h-4 w-7 ${color}`} aria-hidden>
        <rect x="1" y="1.5" width="22" height="13" rx="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M25 5.500v5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <rect x="3.3" y="3.8" width={Math.max(1, 17.4 * percent / 100)} height="8.4" rx="1.2" fill="currentColor" />
        {charging && <path d="M13.2 1.8 8.2 8.800h3.300l-1 5.4 5.2-7.200h-3.300z" fill="#fff" stroke="var(--color-bg)" strokeWidth="1.4" paintOrder="stroke" strokeLinejoin="round" />}
      </svg>
    </span>
  );
}
