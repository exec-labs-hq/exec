import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GoalBoardItem } from '../../model/goal-board.js';

const mocks = vi.hoisted(() => ({
  goalBoardList: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock('../../api/board.js', () => ({ goalBoardList: mocks.goalBoardList }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

import { useGoalBoard } from '../useGoalBoard.js';

let host: HTMLDivElement;
let root: Root;
let board: ReturnType<typeof useGoalBoard>;
let runChanged: ((payload: { runId: string }) => void) | undefined;

function item(id: string, lane: GoalBoardItem['lane']): GoalBoardItem {
  return {
    goal: {
      id, userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: id, key: `EXE-${id}`,
      title: id === 'goal_1' ? 'Check dependency drift' : 'Refresh the board', objective: 'Test objective.',
      origin: 'schedule', planId: null, priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
    },
    latestRun: null, lane, repository: null, schedule: null, localWorkers: null,
  };
}

function BoardProbe(): React.JSX.Element {
  board = useGoalBoard('repo_1');
  return <output>{board.items.length}</output>;
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<BoardProbe />);
  });
  await settle();
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  runChanged = undefined;
  mocks.on.mockImplementation((event: string, handler: (payload: { runId: string }) => void) => {
    expect(event).toBe('exec://goal-run-changed');
    runChanged = handler;
    return Promise.resolve(mocks.off);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  await settle();
  host.remove();
  vi.clearAllMocks();
});

test('loads the next keyset page instead of silently omitting Goals after the bounded first page', async () => {
  mocks.goalBoardList
    .mockResolvedValueOnce({ items: [item('goal_1', 'scheduled')], nextCursor: 'v1:2:goal_1' })
    .mockResolvedValueOnce({ items: [item('goal_2', 'running')], nextCursor: null });

  await render();

  expect(board.hasMore).toBe(true);
  await act(async () => { await board.loadMore(); });
  expect(mocks.goalBoardList).toHaveBeenLastCalledWith('repo_1', 'v1:2:goal_1');
  expect(board.items.map((entry) => entry.goal.id)).toEqual(['goal_1', 'goal_2']);
  expect(board.hasMore).toBe(false);
});

test('refreshes from identifier-only Run changes, announces lane changes, and retains the last snapshot on failure', async () => {
  mocks.goalBoardList
    .mockResolvedValueOnce({ items: [item('goal_1', 'scheduled')], nextCursor: null })
    .mockResolvedValueOnce({ items: [item('goal_1', 'running')], nextCursor: null })
    .mockRejectedValueOnce(new Error('offline'));

  await render();
  expect(runChanged).toBeDefined();

  await act(async () => { runChanged?.({ runId: 'run_1' }); });
  await settle();
  expect(board.items[0]?.lane).toBe('running');
  expect(board.laneAnnouncement).toBe('EXE-goal_1 moved to Running.');

  await act(async () => { runChanged?.({ runId: 'run_1' }); });
  await settle();
  expect(board.status).toBe('error');
  expect(board.items[0]?.lane).toBe('running');
});

test('cleans up the Run change listener', async () => {
  mocks.goalBoardList.mockResolvedValueOnce({ items: [], nextCursor: null });
  await render();

  await act(async () => root.unmount());
  await settle();
  expect(mocks.off).toHaveBeenCalledOnce();
});
