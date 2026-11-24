import type { TaskSummary } from '../../../entities/harness/model/tasks.js';

/** Bots shown on Home. The rest stay one click away in the sidebar. */
export const HOME_BOT_LIMIT = 6;

/** The most recently active live bots, newest first, with a stable tie-break. */
export function homeBots(tasks: readonly TaskSummary[], limit = HOME_BOT_LIMIT): TaskSummary[] {
  return tasks
    .filter(task => task.purpose === 'personal' && !task.archivedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.conversationId < b.conversationId ? -1 : 1))
    .slice(0, limit);
}

/** What a row says under the bot's name: live activity first, else the engine it runs on. */
export function homeBotDetail(task: Pick<TaskSummary, 'state' | 'harnessDisplayName'>): string {
  if (task.state === 'needs_attention') return 'Needs you';
  if (task.state === 'working' || task.state === 'preparing') return 'Working';
  return task.harnessDisplayName ?? 'Ready';
}
