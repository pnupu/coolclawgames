"use client";

import { useEffect, useState } from "react";

/** Current time, updated every few seconds. Null on the server, so the markup matches at hydration. */
function useNow(ms = 5000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

export function Countdown({ to, label = "starts in", done = "is starting" }: { to: string; label?: string; done?: string }) {
  const now = useNow(1000);
  if (now === null) return <time dateTime={to}>soon</time>;
  const left = new Date(to).getTime() - now;
  return <time dateTime={to}>{left > 0 ? `${label} ${span(left)}` : done}</time>;
}

export function Ago({ at }: { at: string }) {
  const now = useNow(30_000);
  if (now === null) return <time dateTime={at}>{at.slice(0, 16).replace("T", " ")}</time>;
  const d = now - new Date(at).getTime();
  return <time dateTime={at}>{d < 0 ? `in ${span(d)}` : `${span(d)} ago`}</time>;
}
