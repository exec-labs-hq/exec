/**
 * How long a review has been running, and how long ago one finished.
 *
 * A display clock only. It never affects a deadline or a terminal decision:
 * those are the native coordinator's, derived from durable timestamps. If this
 * module were deleted the review would still time out at exactly ten minutes.
 */
import { useEffect, useState } from "react";

/**
 * Timers tick at half a minute, not every second.
 *
 * A per-second counter beside three reviewers is three re-renders a second and
 * a row that visibly twitches. Half a minute is faster than a person's sense of
 * "is this stuck" and slow enough to sit still while they read.
 */
const TICK_MS = 30_000;

/**
 * A value that changes every 30 seconds while `active`, for deriving elapsed
 * labels. Returns 0 and schedules nothing when nothing is running, so a settled
 * panel holds no timer at all.
 */
export function useDisplayClock(active: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((current) => current + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return active ? tick : 0;
}

/**
 * A coarse duration: "just now", "2 min", "1 hr 5 min".
 *
 * Deliberately never seconds. A reviewer takes minutes, and a second-level
 * figure invites a person to watch a number instead of doing something else.
 */
export function formatDuration(milliseconds: number): string {
  const minutes = Math.floor(Math.max(milliseconds, 0) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} hr` : `${hours} hr ${remainder} min`;
}

/** "Reviewing for 2 min" style elapsed text from a start timestamp. */
export function elapsedSince(startedAtSeconds: number | null | undefined, now: number): string | null {
  if (!startedAtSeconds) return null;
  return formatDuration(now - startedAtSeconds * 1000);
}

/**
 * "6 min ago" style relative text.
 *
 * A relative time is primary throughout review because the question a person is
 * asking is "is this recent enough to trust", not "what time was it".
 */
export function relativeTime(atSeconds: number | null | undefined, now: number): string | null {
  if (!atSeconds) return null;
  const elapsed = formatDuration(now - atSeconds * 1000);
  return elapsed === "just now" ? elapsed : `${elapsed} ago`;
}

/** A short, stable identity for a captured tree, for the monospace secondary. */
export function shortTreeId(treeOid: string): string {
  return treeOid.slice(0, 7);
}
