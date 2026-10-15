import { useEffect, useState } from 'react';

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * Elapsed time since `startedAt` (epoch ms), derived from the clock on every tick so a remount
 * (tab or worktree switch) or a throttled background timer never resets or slows it. Without a
 * known start it counts from mount. Always releases its interval.
 */
export function useActivityElapsed(startedAt: number | null): string {
  const [mountedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  return formatElapsed(Math.max(0, Math.floor((now - (startedAt ?? mountedAt)) / 1000)));
}
