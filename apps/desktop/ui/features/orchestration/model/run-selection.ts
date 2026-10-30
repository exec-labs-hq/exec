import type { RunView, WorkerView } from './contracts.js';

/** True for a run that has delegated at least one agent, so more than its own root. */
const hasDelegated = (run: RunView): boolean => run.workers.some((worker) => worker.role === 'worker');

/** The newest of `runs` by creation time. Equal times resolve to the later entry. */
function newest(runs: readonly RunView[]): RunView | null {
  let found: RunView | null = null;
  for (const run of runs) {
    if (!found || run.createdAtMs >= found.createdAtMs) found = run;
  }
  return found;
}

/**
 * The run that stands for each workspace thread: its newest run that has delegated anyone.
 *
 * A worktree keeps one run per chat, and a run stays open long after its chat went quiet, so a
 * thread usually holds many. The newest is the orchestration the person just started. A newer
 * run that has delegated nobody (a chat that only looked at the catalog) does not replace one
 * that is doing work. A thread with no delegating run falls back to its newest run.
 */
export function currentRunPerThread(runs: readonly RunView[]): Map<string, RunView> {
  const threadIds = new Set(runs.map((run) => run.threadId));
  const byThread = new Map<string, RunView>();
  for (const threadId of threadIds) {
    const inThread = runs.filter((run) => run.threadId === threadId);
    const current = newest(inThread.filter(hasDelegated)) ?? newest(inThread);
    if (current) byThread.set(threadId, current);
  }
  return byThread;
}

export interface RunLookup {
  /** The tab's worker or chat id. */
  targetId: string | null;
  activeConversationId: string | null;
  tabTitle: string | null;
}

/**
 * The run a tab belongs to, decided only by what the tab is.
 *
 * Its own chat as the parent comes first, then a worker it shows, then a worker of the same
 * name. The newest run wins inside each step. A tab that is none of these gets no run: another
 * chat's orchestration in the same worktree is not its context, however recent.
 * The name step only looks at delegated workers. A root carries its chat's title, and two chats
 * that began with the same prompt would otherwise share one run, and its Stop.
 */
export function runForTab(runs: readonly RunView[], lookup: RunLookup): RunView | null {
  const { targetId, activeConversationId, tabTitle } = lookup;
  const ids = [targetId, activeConversationId].filter((id): id is string => !!id);
  const isParent = (run: RunView): boolean => run.parentConversationId !== null && ids.includes(run.parentConversationId);
  const showsWorker = (worker: WorkerView): boolean =>
    ids.includes(worker.id) || (worker.conversationId !== null && ids.includes(worker.conversationId));
  return (
    newest(runs.filter(isParent))
    ?? newest(runs.filter((run) => run.workers.some(showsWorker)))
    ?? newest(runs.filter((run) => !!tabTitle && run.workers.some((worker) => worker.role === 'worker' && worker.title === tabTitle)))
  );
}

/**
 * What a dismissal of the strip applies to: this run as it stands now.
 *
 * Starting another agent changes the key, so a strip the person closed comes back for the new
 * orchestration, and stays closed until then. Queued agents are not counted because they have
 * not started, and a queued agent that starts is counted once.
 */
export function runBarDismissKey(run: RunView): string {
  const started = run.workers.filter((worker) => worker.role === 'worker' && worker.liveness !== 'queued');
  return `${run.runId}:${started.length}`;
}

/** Explicit run selection affects the workspace panel only, never chat ownership. */
export function selectedRunsPerThread(runs: readonly RunView[], selected: ReadonlyMap<string, string>): Map<string, RunView> {
  const result = currentRunPerThread(runs);
  for (const [threadId, runId] of selected) {
    const run = runs.find((candidate) => candidate.threadId === threadId && candidate.runId === runId);
    if (run) result.set(threadId, run);
  }
  return result;
}
