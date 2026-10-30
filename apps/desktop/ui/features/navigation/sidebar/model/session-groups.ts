/**
 * The full session list, grouped by what a person would do about each session.
 *
 * Order is by need: what waits on you, what failed, what is moving, then the quiet
 * rest. The daemon already sorts rows most pressing first, so a group keeps that order.
 */
import type { SessionStatus } from '../../../orchestration/model/sessions.js';
import type { PopoverSessionItem } from './worktree-activity.js';

export interface SessionGroup {
  id: string;
  label: string;
  items: PopoverSessionItem[];
}

export type SessionTimeFilter = 'all' | 'today' | 'yesterday' | 'earlier';

export interface SessionTimeTab {
  id: SessionTimeFilter;
  label: string;
  count: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const GROUPS: readonly { id: string; label: string; statuses: readonly SessionStatus[] }[] = [
  { id: 'needs_you', label: 'Needs you', statuses: ['needs_you'] },
  { id: 'failed', label: 'Failed', statuses: ['failed'] },
  { id: 'in_progress', label: 'In progress', statuses: ['working', 'waiting', 'starting'] },
  { id: 'queued', label: 'Queued', statuses: ['queued'] },
  { id: 'idle', label: 'Idle', statuses: ['idle'] },
  { id: 'done', label: 'Done', statuses: ['done'] },
  { id: 'stopped', label: 'Stopped', statuses: ['stopped'] },
];

/** Non-empty groups, in the order above. */
export function groupSessions(items: readonly PopoverSessionItem[]): SessionGroup[] {
  return GROUPS.map(({ id, label, statuses }) => ({
    id,
    label,
    items: items.filter((item) => statuses.includes(item.status)),
  })).filter((group) => group.items.length > 0);
}

/** Classifies a session timestamp into Today (<24h), Yesterday (24h-48h), or Earlier (2d+). */
export function sessionTimeBucket(
  updatedAtMs?: number,
  nowMs: number = Date.now(),
): Exclude<SessionTimeFilter, 'all'> {
  if (typeof updatedAtMs !== 'number' || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return 'today';
  }
  const timestampMs = updatedAtMs < 1e11 ? updatedAtMs * 1000 : updatedAtMs;
  const elapsedMs = Math.max(0, nowMs - timestampMs);
  if (elapsedMs < DAY_MS) return 'today';
  if (elapsedMs < 2 * DAY_MS) return 'yesterday';
  return 'earlier';
}

/** Builds time-horizon filter tabs when sessions span more than one time period. */
export function buildSessionTimeTabs(
  items: readonly PopoverSessionItem[],
  nowMs: number = Date.now(),
): SessionTimeTab[] {
  let today = 0;
  let yesterday = 0;
  let earlier = 0;
  for (const item of items) {
    const bucket = sessionTimeBucket(item.updatedAtMs, nowMs);
    if (bucket === 'today') today += 1;
    else if (bucket === 'yesterday') yesterday += 1;
    else earlier += 1;
  }
  const buckets: SessionTimeTab[] = [
    { id: 'today', label: 'Today', count: today },
    { id: 'yesterday', label: 'Yesterday', count: yesterday },
    { id: 'earlier', label: 'Earlier', count: earlier },
  ];
  const nonEmptyBuckets = buckets.filter((tab) => tab.count > 0);
  if (nonEmptyBuckets.length <= 1) return [];
  return [{ id: 'all', label: 'All', count: items.length }, ...nonEmptyBuckets];
}

export function filterSessionsByTime(
  items: readonly PopoverSessionItem[],
  filter: SessionTimeFilter,
  nowMs: number = Date.now(),
): PopoverSessionItem[] {
  if (filter === 'all') return [...items];
  return items.filter((item) => sessionTimeBucket(item.updatedAtMs, nowMs) === filter);
}
