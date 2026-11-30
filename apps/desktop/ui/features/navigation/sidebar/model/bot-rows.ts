import type { TaskState, TaskSummary } from '../../../../entities/harness/model/tasks.js';

/** Personal bots, and the legacy rows that predate them and keep their existing behavior. */
export interface BotGroups {
  bots: TaskSummary[];
  earlier: TaskSummary[];
}

/** Order is preserved within each group, so expanded and collapsed lists always agree. */
export function splitBots(tasks: readonly TaskSummary[]): BotGroups {
  const groups: BotGroups = { bots: [], earlier: [] };
  for (const task of tasks) (task.purpose === 'personal' ? groups.bots : groups.earlier).push(task);
  return groups;
}

/** State words come only from authoritative activity; nothing like "online" is invented. */
export function botStateLabel(state: TaskState): 'Ready' | 'Working' | 'Needs you' {
  if (state === 'needs_attention') return 'Needs you';
  return state === 'working' || state === 'preparing' ? 'Working' : 'Ready';
}

const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** A compact last-activity stamp: a clock time today, then "Yesterday", a weekday, or a short date. */
export function botActivityStamp(updatedAt: number, now: number = Date.now()): string {
  const at = updatedAt < 1_000_000_000_000 ? updatedAt * 1_000 : updatedAt;
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Date(at).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
