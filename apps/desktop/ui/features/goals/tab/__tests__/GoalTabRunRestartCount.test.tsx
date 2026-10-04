import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { GoalTabRun } from '../../model/goal-tab.js';
import { GoalTabRunList } from '../GoalTabRunList.js';

let host: HTMLDivElement;
let root: Root;

function tabRun(): GoalTabRun {
  return {
    id: 'run_2', goalId: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', attemptNo: 2, reseatCount: 2,
    trigger: 'chat', threadId: 'thread_1', parentConversationId: 'conversation_2', phase: 'running', outcome: null,
    briefSnapshot: 'Continue the implementation.', maxRunSeconds: 3600, reportTimestampMs: 1, scheduledForMs: null,
    deadlineAtMs: null, startedAtMs: 1, endedAtMs: null, version: 1, createdAtMs: 1, updatedAtMs: 2,
  };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('surfaces a nonzero restart count in the Goal run history', async () => {
  await act(async () => {
    root.render(<GoalTabRunList runs={[tabRun()]} selectedRunId="run_2" hasMore={false} loadingMore={false} onSelectRun={() => undefined} onLoadMore={() => undefined} />);
  });

  expect(host.querySelector('[data-goal-run-restarts]')?.textContent).toBe('restarted 2 times');
});
