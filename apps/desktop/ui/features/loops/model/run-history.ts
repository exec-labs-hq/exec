import type { LoopRun } from './loop-run.js';

export type RunTab = 'all' | 'needs_you';

export interface RunDayGroup {
  /** Local calendar day, `YYYY-MM-DD`. Stable across renders, unlike the label. */
  key: string;
  label: string;
  runs: LoopRun[];
}

/** The moment a Run belongs to on the timeline: when it began, or when it was queued. */
export function runMoment(run: LoopRun): number {
  return run.startedAtMs ?? run.createdAtMs;
}

export function runNeedsYou(run: LoopRun): boolean {
  return run.waitingOnPerson === true;
}

export function filterRuns(runs: readonly LoopRun[], tab: RunTab): LoopRun[] {
  return tab === 'needs_you' ? runs.filter(runNeedsYou) : [...runs];
}

const dayKey = (at: Date): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

function dayLabel(at: Date, now: Date): string {
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate());
  // Rounding absorbs the 23 and 25 hour days around a clock change.
  const daysAgo = Math.round((startOfDay(now).getTime() - startOfDay(at).getTime()) / 86_400_000);
  if (daysAgo === 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  return at.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Buckets Runs by local day, keeping the caller's order (newest first) within and across days. */
export function groupRunsByDay(runs: readonly LoopRun[], now: Date = new Date()): RunDayGroup[] {
  const groups = new Map<string, RunDayGroup>();
  for (const run of runs) {
    const at = new Date(runMoment(run));
    const key = dayKey(at);
    const group = groups.get(key) ?? { key, label: dayLabel(at, now), runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Compact elapsed time for a row, such as `42s`, `1m 52s` or `1h 5m`. `null` while it has not ended. */
export function formatElapsed(startedAtMs: number | null, endedAtMs: number | null): string | null {
  if (startedAtMs === null || endedAtMs === null || endedAtMs < startedAtMs) return null;
  const seconds = Math.round((endedAtMs - startedAtMs) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return minutes % 60 === 0 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
