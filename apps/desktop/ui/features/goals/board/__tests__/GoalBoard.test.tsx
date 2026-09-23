import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GoalBoardItem } from '../../model/goal-board.js';

const mocks = vi.hoisted(() => ({
  useGoalBoard: vi.fn(),
  loadMore: vi.fn(),
}));

vi.mock('../../runtime/useGoalBoard.js', () => ({ useGoalBoard: mocks.useGoalBoard }));

import { GoalBoard } from '../GoalBoard.js';

let host: HTMLDivElement;
let root: Root;

function boardItem(overrides: Partial<GoalBoardItem> = {}): GoalBoardItem {
  return {
    goal: {
      id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'drift', key: 'EXE-21',
      title: 'Check dependency drift', objective: 'Review dependencies.', origin: 'schedule', planId: null,
      priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
    },
    latestRun: null, lane: 'scheduled', repository: null, schedule: null, localWorkers: null,
    ...overrides,
  };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.useGoalBoard.mockReturnValue({
    items: [boardItem()], status: 'ready', hasMore: true, loadingMore: false,
    laneAnnouncement: 'EXE-21 moved to Running.', refresh: vi.fn(), loadMore: mocks.loadMore,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('makes more Goals and lane changes available to both sighted and assistive-technology users', async () => {
  await act(async () => {
    root.render(<GoalBoard repositoryId="repo_1" onOpenGoal={() => undefined} />);
  });

  const announcement = host.querySelector('[role="status"]');
  expect(announcement?.getAttribute('aria-live')).toBe('polite');
  expect(announcement?.textContent).toBe('EXE-21 moved to Running.');
  const button = [...host.querySelectorAll('button')].find((entry) => entry.textContent?.includes('Load more goals'));
  expect(button).toBeDefined();
  await act(async () => button?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(mocks.loadMore).toHaveBeenCalledOnce();
});

test('opens the in-place Goal Inspector on card click and allows opening in workspace', async () => {
  const needsYouItem = boardItem({
    lane: 'needs_you',
    latestRun: {
      id: 'run_1', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 1,
      reseatCount: 0, phase: 'review', outcome: null, briefSnapshot: 'Review OAuth changes.',
    },
  });
  const onOpenGoal = vi.fn();
  mocks.useGoalBoard.mockReturnValue({
    items: [needsYouItem], status: 'ready', hasMore: false, loadingMore: false,
    laneAnnouncement: '', refresh: vi.fn(), loadMore: mocks.loadMore,
  });

  await act(async () => {
    root.render(<GoalBoard repositoryId="repo_1" onOpenGoal={onOpenGoal} />);
  });

  // Clicking the card opens the inspector in-place
  const card = host.querySelector<HTMLButtonElement>('button[aria-label^="Open goal"]');
  await act(async () => card?.click());

  const inspector = host.querySelector('[role="dialog"]');
  expect(inspector).not.toBeNull();
  expect(inspector?.textContent).toContain('Check dependency drift');
  expect(inspector?.textContent).toContain('EXE-21');

  // Clicking "Open in Workspace →" directs to the workspace
  const openButton = [...host.querySelectorAll('button')].find((entry) => entry.textContent?.includes('Open in Workspace'));
  expect(openButton).toBeDefined();
  await act(async () => openButton?.click());
  expect(onOpenGoal).toHaveBeenLastCalledWith(needsYouItem);

  // Closing inspector removes the inspector
  const closeButton = host.querySelector<HTMLButtonElement>('button[aria-label="Close inspector"]');
  await act(async () => closeButton?.click());
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
