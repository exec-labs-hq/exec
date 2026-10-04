import { useEffect, useState } from 'react';

/**
 * The current time, refreshed every `intervalMs`, for relative labels such as
 * "5m ago" that would otherwise freeze at the last render.
 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
