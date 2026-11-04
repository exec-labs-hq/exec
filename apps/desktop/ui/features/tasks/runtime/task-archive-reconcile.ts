import type { TaskPage, TaskSummary } from '../../../entities/harness/model/tasks.js';
import { HOST_UNRESPONSIVE_CODE } from '../../../platform/tauri/client.js';
import { loadArchivedTasks, loadTasks } from '../../../platform/tauri/harness/tasks.js';

/** Total wall time for reconciliation, reads included. */
export const RECONCILE_DEADLINE_MS = 40_000;
const RECONCILE_INTERVAL_MS = 5_000;

export type ArchiveReconciliation = 'committed' | 'unproven' | 'stale';

/**
 * The renderer watchdog reports `host_unresponsive`. Independently, the shell's unary lane
 * (`DaemonSupervisor::call`, 45s) answers a missed deadline with `engine_unavailable` while
 * the daemon keeps archiving. Every other error is a definite failure.
 */
const UNKNOWN_OUTCOME_CODES = new Set([HOST_UNRESPONSIVE_CODE, 'engine_unavailable']);

export function archiveOutcomeUnknown(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && UNKNOWN_OUTCOME_CODES.has(code);
}

/** Task pages are ordered updatedAt DESC, conversationId DESC. */
function listsBefore(a: TaskSummary, b: TaskSummary): boolean {
  return a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && a.conversationId > b.conversationId);
}

/** An absent task is archived only if this page is complete or covers where it would sort. */
export function pageProvesAbsence(page: TaskPage, conversationId: string, previous: TaskSummary | undefined): boolean {
  if (page.tasks.some(task => task.conversationId === conversationId)) return false;
  if (page.nextCursor === null) return true;
  const last = page.tasks[page.tasks.length - 1];
  return Boolean(previous && last && !listsBefore(last, previous));
}

function timeBoxed<T>(read: Promise<T>, ms: number): Promise<T | typeof EXPIRED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<typeof EXPIRED>(resolve => { timer = setTimeout(() => resolve(EXPIRED), ms); });
  return Promise.race([read, expiry]).finally(() => clearTimeout(timer));
}
const EXPIRED = Symbol('expired');

/**
 * After an unknown archive outcome, re-reads the authoritative task list one read at a
 * time until a deadline. Never re-issues the archive. `isCurrent` fences every read result.
 */
export async function reconcileArchive(options: {
  conversationId: string;
  previous: TaskSummary | undefined;
  scopeId: string | null;
  isCurrent: () => boolean;
}): Promise<ArchiveReconciliation> {
  const { conversationId, previous, scopeId, isCurrent } = options;
  const deadline = Date.now() + RECONCILE_DEADLINE_MS;
  while (Date.now() + RECONCILE_INTERVAL_MS < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, RECONCILE_INTERVAL_MS));
    if (!isCurrent()) return 'stale';
    const remaining = (): number => Math.max(deadline - Date.now(), 0);
    try {
      const page = await timeBoxed(loadTasks(), remaining());
      if (!isCurrent()) return 'stale';
      if (page === EXPIRED) break;
      if (page.scopeId === scopeId && pageProvesAbsence(page, conversationId, previous)) return 'committed';
      if (page.scopeId === scopeId && page.tasks.every(task => task.conversationId !== conversationId)) {
        // Inconclusive active page: only a positive archived marker can prove the commit.
        const marked = await timeBoxed(loadArchivedTasks(), remaining());
        if (!isCurrent()) return 'stale';
        if (marked === EXPIRED) break;
        if (marked.scopeId === scopeId && marked.tasks.some(task => task.conversationId === conversationId
          && typeof task.archivedAt === 'number' && Number.isFinite(task.archivedAt) && task.archivedAt > 0)) {
          return 'committed';
        }
      }
    } catch {
      // A failed read proves nothing; the deadline bounds further attempts.
    }
  }
  return isCurrent() ? 'unproven' : 'stale';
}
