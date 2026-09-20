import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

import {
  GOAL_TAB_RUN_PAGE_LIMIT,
  createPlanGoal,
  goalRunStart,
  goalTabGet,
  goalTabListRuns,
  goalTabListWorkers,
  goalTabReadJournal,
} from '../api/goal-tab.js';

const goal = {
  id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'oauth', key: 'EXE-14',
  title: 'Add OAuth', objective: 'Implement OAuth.', origin: 'chat', planId: null, priority: 'none', version: 1,
  createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
};

const run = {
  id: 'run_1', goalId: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', attemptNo: 1, reseatCount: 0,
  trigger: 'chat', threadId: 'thread_1', parentConversationId: null, phase: 'planning', outcome: null, briefSnapshot: 'Implement OAuth.',
  maxRunSeconds: 3600, reportTimestampMs: 0, scheduledForMs: null, deadlineAtMs: null, startedAtMs: null, endedAtMs: null,
  version: 1, createdAtMs: 1, updatedAtMs: 2,
};

test('uses bounded Goal and Run history requests', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ goal, runs: { items: [run], nextCursor: 'v1:1:run_1' } });
  const detail = await goalTabGet('goal_1');
  expect(mocks.invokeFinite).toHaveBeenCalledWith('goal_get', { goal_id: 'goal_1', run_cursor: null, run_limit: GOAL_TAB_RUN_PAGE_LIMIT });
  expect(detail.runs.items[0]?.attemptNo).toBe(1);

  mocks.invokeFinite.mockResolvedValueOnce({ items: [run], nextCursor: null });
  await goalTabListRuns('goal_1', 'v1:1:run_1');
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('run_list', { goal_id: 'goal_1', cursor: 'v1:1:run_1', limit: GOAL_TAB_RUN_PAGE_LIMIT });
});

test('journal reads never send a renderer-controlled page size and worker reads are thread-scoped', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ entries: [{ sequence: 1, kind: 'analyze', body: 'Read spec.' }], next: 'cursor_1' });
  const journal = await goalTabReadJournal('run_1');
  expect(mocks.invokeFinite).toHaveBeenCalledWith('run_read_journal', { run_id: 'run_1', cursor: null });
  expect(journal.entries).toHaveLength(1);

  mocks.invokeFinite.mockResolvedValueOnce({ workers: [], cursor: '0:', hasMore: false });
  await goalTabListWorkers('thread_1');
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('run_list_workers', { thread_id: 'thread_1', since: '0:' });
});

test('creates a repository-backed Plan Goal and starts a Run without a lane', async () => {
  const attachedGoal = { ...goal, origin: 'plan', planId: 'plan_1', version: 2 };
  mocks.invokeFinite.mockResolvedValueOnce({ ...goal, origin: 'plan' });
  mocks.invokeFinite.mockResolvedValueOnce(attachedGoal);

  await expect(createPlanGoal({
    repositoryId: 'repo_1', slug: 'add-oauth', title: 'Add OAuth', objective: 'Implement OAuth.', planId: 'plan_1',
  })).resolves.toMatchObject({ id: 'goal_1', planId: 'plan_1' });
  expect(mocks.invokeFinite.mock.calls.slice(-2)).toEqual([
    ['goal_create', {
      repository_id: 'repo_1', slug: 'add-oauth', title: 'Add OAuth', objective: 'Implement OAuth.', origin: 'plan',
    }],
    ['goal_attach_plan', { goal_id: 'goal_1', plan_id: 'plan_1', expected_version: 1 }],
  ]);

  mocks.invokeFinite.mockResolvedValueOnce({ runId: 'run_2', admitted: true, reasonCode: null });
  await expect(goalRunStart('goal_1', 'request_1')).resolves.toEqual({ runId: 'run_2', admitted: true, reasonCode: null });
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('run_start', { goal_id: 'goal_1', request_id: 'request_1' });
});
