import { useEffect, useState } from 'react';

const TICK_MS = 30_000;

/** A low-frequency presentation clock that never influences review lifetime. */
export function useDisplayClock(active: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((current) => current + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return active ? tick : 0;
}

export function formatDuration(milliseconds: number): string {
  const minutes = Math.floor(Math.max(milliseconds, 0) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} hr` : `${hours} hr ${remainder} min`;
}

export function elapsedSince(startedAtSeconds: number | null | undefined, now: number): string | null {
  if (!startedAtSeconds) return null;
  return formatDuration(now - startedAtSeconds * 1000);
}

export function relativeTime(atSeconds: number | null | undefined, now: number): string | null {
  if (!atSeconds) return null;
  const elapsed = formatDuration(now - atSeconds * 1000);
  return elapsed === 'just now' ? elapsed : `${elapsed} ago`;
}

export function shortTreeId(treeOid: string): string {
  return treeOid.slice(0, 7);
}
