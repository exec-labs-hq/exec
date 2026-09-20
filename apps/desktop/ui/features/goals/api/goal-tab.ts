import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import {
  decodeGoalTabDetail,
  decodeGoalTabGoal,
  decodeGoalTabJournalPage,
  decodeGoalTabRunPage,
  decodeGoalTabWorkerPage,
  type GoalTabDetail,
  type GoalTabJournalPage,
  type GoalTabRunPage,
  type GoalTabWorkerPage,
} from '../model/goal-tab.js';

export const GOAL_TAB_RUN_PAGE_LIMIT = 50;

export interface GoalStartResult {
  runId: string | null;
  admitted: boolean;
  reasonCode: 'already_running' | 'no_active_repository_thread' | null;
}

export async function createPlanGoal(input: {
  repositoryId: string;
  slug: string;
  title: string;
  objective: string;
  planId: string;
}): Promise<GoalTabDetail['goal']> {
  if (isBrowserPreview) return unavailable();
  const created = decodeGoalTabGoal(await invokeFinite<unknown>('goal_create', {
    repository_id: input.repositoryId,
    slug: input.slug,
    title: input.title,
    objective: input.objective,
    origin: 'plan',
  }));
  return decodeGoalTabGoal(await invokeFinite<unknown>('goal_attach_plan', {
    goal_id: created.id,
    plan_id: input.planId,
    expected_version: created.version,
  }));
}

export async function goalRunStart(goalId: string, requestId: string): Promise<GoalStartResult> {
  if (isBrowserPreview) return unavailable();
  const value = await invokeFinite<unknown>('run_start', { goal_id: goalId, request_id: requestId });
  const result = record(value, 'Goal Run start');
  const reasonCode = result.reasonCode;
  if (reasonCode !== null && reasonCode !== undefined && reasonCode !== 'already_running' && reasonCode !== 'no_active_repository_thread') {
    throw new Error('Goal Run start is malformed.');
  }
  return {
    runId: result.runId === null || result.runId === undefined ? null : stringValue(result.runId, 'runId'),
    admitted: booleanValue(result.admitted, 'admitted'),
    reasonCode: reasonCode ?? null,
  };
}

export async function goalTabGet(goalId: string, runCursor?: string): Promise<GoalTabDetail> {
  if (isBrowserPreview) return unavailable();
  const value = await invokeFinite<unknown>('goal_get', {
    goal_id: goalId,
    run_cursor: runCursor ?? null,
    run_limit: GOAL_TAB_RUN_PAGE_LIMIT,
  });
  return decodeGoalTabDetail(value);
}

export async function goalTabListRuns(goalId: string, cursor?: string): Promise<GoalTabRunPage> {
  if (isBrowserPreview) return unavailable();
  const value = await invokeFinite<unknown>('run_list', {
    goal_id: goalId,
    cursor: cursor ?? null,
    limit: GOAL_TAB_RUN_PAGE_LIMIT,
  });
  return decodeGoalTabRunPage(value);
}

/** The daemon fixes Journal pages at 50 entries. The renderer cannot increase that bound. */
export async function goalTabReadJournal(runId: string, cursor?: string): Promise<GoalTabJournalPage> {
  if (isBrowserPreview) return unavailable();
  const value = await invokeFinite<unknown>('run_read_journal', {
    run_id: runId,
    cursor: cursor ?? null,
  });
  return decodeGoalTabJournalPage(value);
}

export async function goalTabListWorkers(threadId: string, since?: string): Promise<GoalTabWorkerPage> {
  if (isBrowserPreview) return unavailable();
  const value = await invokeFinite<unknown>('run_list_workers', {
    thread_id: threadId,
    since: since ?? '0:',
  });
  return decodeGoalTabWorkerPage(value);
}

function unavailable(): never {
  throw new Error('Goal data is unavailable in the browser preview.');
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} is malformed.`);
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} is malformed.`);
  return value;
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} is malformed.`);
  return value;
}
