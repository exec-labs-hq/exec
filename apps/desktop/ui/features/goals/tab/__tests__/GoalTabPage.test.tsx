import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GoalTabDetail } from '../../model/goal-tab.js';

const mocks = vi.hoisted(() => ({
  useGoalTab: vi.fn(),
  useGoalRunJournal: vi.fn(),
  useGoalRunWorkers: vi.fn(),
}));

vi.mock('../../runtime/useGoalTab.js', () => ({ useGoalTab: mocks.useGoalTab }));
vi.mock('../../runtime/useGoalRunJournal.js', () => ({ useGoalRunJournal: mocks.useGoalRunJournal }));
vi.mock('../../runtime/useGoalRunWorkers.js', () => ({ useGoalRunWorkers: mocks.useGoalRunWorkers }));

import { GoalTabPage } from '../GoalTabPage.js';

let host: HTMLDivElement;
let root: Root;

function detail(): GoalTabDetail {
  return {
    goal: {
      id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'oauth', key: 'EXE-14',
      title: 'Add OAuth device flow', objective: 'Implement OAuth.', origin: 'plan', planId: 'plan_1', priority: 'none',
      version: 1, createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
    },
    runs: {
      items: [{
        id: 'run_2', goalId: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', attemptNo: 2,
        reseatCount: 0, trigger: 'plan', threadId: 'thread_1', parentConversationId: 'conversation_1', phase: 'running', outcome: null,
        briefSnapshot: 'Implement OAuth.', maxRunSeconds: 3600, reportTimestampMs: 0, scheduledForMs: null, deadlineAtMs: null,
        startedAtMs: 10, endedAtMs: null, version: 1, createdAtMs: 10, updatedAtMs: Date.now(),
      }],
      nextCursor: 'v1:1:run_1',
    },
  };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.useGoalTab.mockReturnValue({ detail: detail(), status: 'ready', error: null, loadingMoreRuns: false, refresh: vi.fn(), loadMoreRuns: vi.fn() });
  mocks.useGoalRunJournal.mockReturnValue({ entries: [{ sequence: 1, kind: 'analyze', body: 'Read the specification.' }], status: 'ready', hasMore: false, loadingMore: false, loadMore: vi.fn() });
  mocks.useGoalRunWorkers.mockReturnValue({ workers: [{ workerId: 'w_1', execTaskId: null, roleName: 'Implementer', title: 'OAuth endpoint', liveness: 'working', generation: 1, holdsWriteLease: false, pendingMail: 0, queuedForMs: null, updatedAtMs: 2, cursor: '2:w_1' }], status: 'ready', hasMore: false, loadingMore: false, loadMore: vi.fn() });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('renders Runs by default with the selected Run journal and worker rows', async () => {
  await act(async () => root.render(<GoalTabPage goalId="goal_1" />));
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Runs');
  expect(host.textContent).toContain('Run 2');
  expect(host.textContent).toContain('Read the specification.');
  expect(host.textContent).toContain('OAuth endpoint');
  expect(mocks.useGoalRunJournal).toHaveBeenCalledWith('run_2');
  expect(mocks.useGoalRunWorkers).toHaveBeenCalledWith('thread_1');
});

test('mounts PlanEditorPage only through the supplied Plan boundary', async () => {
  const renderPlan = vi.fn(() => <div data-plan-editor>Current Plan editor</div>);
  await act(async () => root.render(<GoalTabPage goalId="goal_1" renderPlan={renderPlan} />));
  const plan = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === 'Plan');
  await act(async () => plan?.click());
  expect(renderPlan).toHaveBeenCalledWith('plan_1');
  expect(host.querySelector('[data-plan-editor]')?.textContent).toBe('Current Plan editor');
});

test('opens Changes with the selected Run context', async () => {
  const renderChanges = vi.fn(() => <div data-changes>Existing Changes surface</div>);
  await act(async () => root.render(<GoalTabPage goalId="goal_1" renderChanges={renderChanges} />));
  const changes = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === 'Changes');
  await act(async () => changes?.click());
  expect(renderChanges).toHaveBeenCalledWith(expect.objectContaining({ goal: expect.objectContaining({ id: 'goal_1' }), run: expect.objectContaining({ id: 'run_2' }) }));
  expect(host.querySelector('[data-changes]')?.textContent).toBe('Existing Changes surface');
});

test('notifies the workspace when a person selects a different view', async () => {
  const onViewChange = vi.fn();
  await act(async () => root.render(<GoalTabPage goalId="goal_1" onViewChange={onViewChange} />));
  const plan = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === 'Plan');
  await act(async () => plan?.click());
  expect(onViewChange).toHaveBeenCalledWith('plan');
});
