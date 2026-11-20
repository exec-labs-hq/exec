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

/** The name and state a tooltip and an accessible label share. */
export function botLabel(task: Pick<TaskSummary, 'title' | 'state'>): string {
  return `${task.title}, ${botStateLabel(task.state)}`;
}
