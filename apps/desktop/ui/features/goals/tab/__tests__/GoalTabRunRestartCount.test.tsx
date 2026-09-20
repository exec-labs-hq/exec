import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { GoalBoardItem } from '../../model/goal-board.js';
import type { GoalTabRun } from '../../model/goal-tab.js';
import { GoalBoardCard } from '../../board/GoalBoardCard.js';
import { GoalTabRunList } from '../GoalTabRunList.js';

let host: HTMLDivElement;
let root: Root;

function boardItem(): GoalBoardItem {
  return {
    goal: {
      id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'oauth', key: 'EXE-14',
      title: 'Add OAuth device flow', objective: 'Implement the device flow.', origin: 'chat', planId: null,
      priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
    },
    latestRun: {
      id: 'run_2', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 2, reseatCount: 2, phase: 'needs_human',
      outcome: null, briefSnapshot: 'Continue the implementation.',
    },
    lane: 'needs_you', repository: null, schedule: null, localWorkers: null,
  };
}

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

test('surfaces a nonzero restart count inside the existing board live line', async () => {
  await act(async () => {
    root.render(<GoalBoardCard item={boardItem()} laneTitle="Needs you" onOpen={() => undefined} onReview={() => undefined} />);
  });

  expect(host.querySelector('[data-goal-live-line]')?.className).toContain('h-5');
  expect(host.querySelector('[data-goal-run-restarts]')?.textContent).toBe('restarted 2 times');
});

test('surfaces a nonzero restart count in the Goal run history', async () => {
  await act(async () => {
    root.render(<GoalTabRunList runs={[tabRun()]} selectedRunId="run_2" hasMore={false} loadingMore={false} onSelectRun={() => undefined} onLoadMore={() => undefined} />);
  });

  expect(host.querySelector('[data-goal-run-restarts]')?.textContent).toBe('restarted 2 times');
});
