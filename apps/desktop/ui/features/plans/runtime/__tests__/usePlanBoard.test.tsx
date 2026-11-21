import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { PlanBoard, PlanBoardItem } from '../../model/plan-board.js';

const mocks = vi.hoisted(() => ({ planBoardList: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock('../../api/plans.js', () => ({ planBoardList: mocks.planBoardList }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

import { PLAN_POLL_MS, usePlanBoard } from '../usePlanBoard.js';

let host: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof usePlanBoard>;
let repositoryId: string | null;
let runChanged: (() => void) | undefined;
let visibility: DocumentVisibilityState;
const seenStatuses: string[] = [];

function plan(id: string, lane: PlanBoardItem['lane']): PlanBoardItem {
  return {
    folder: `${id}-x`, id, kind: 'feature', lane, invalidReason: null, title: id, summary: '',
    updatedAt: '', threadId: null, authorHarnessId: null, workspaceThreadId: null, checklistDone: 0, checklistTotal: 0, files: [],
    latestReview: null,
  };
}

const board = (...items: PlanBoardItem[]): PlanBoard => ({ projectName: 'Exec', items, truncated: false });

function Probe(): React.JSX.Element {
  state = usePlanBoard(repositoryId);
  seenStatuses.push(state.status);
  return <output>{state.items.length}</output>;
}

async function render(): Promise<void> {
  await act(async () => root.render(<Probe />));
}

async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  seenStatuses.length = 0;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  repositoryId = 'repo_1';
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  mocks.on.mockImplementation((_event: string, handler: () => void) => {
    runChanged = handler;
    return Promise.resolve(mocks.off);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('loads on mount and polls every five seconds while the page is visible', async () => {
  mocks.planBoardList.mockResolvedValue(board(plan('EXE-1', 'planned')));

  await render();
  expect(state.status).toBe('ready');
  expect(mocks.planBoardList).toHaveBeenCalledTimes(1);

  await advance(PLAN_POLL_MS);
  await advance(PLAN_POLL_MS);
  expect(mocks.planBoardList).toHaveBeenCalledTimes(3);
  expect(PLAN_POLL_MS).toBe(5000);
});

test('stops polling while hidden and refreshes as soon as the page is visible again', async () => {
  mocks.planBoardList.mockResolvedValue(board());
  await render();

  visibility = 'hidden';
  await advance(PLAN_POLL_MS * 3);
  expect(mocks.planBoardList).toHaveBeenCalledTimes(1);

  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(mocks.planBoardList).toHaveBeenCalledTimes(2);
});

test('a lane change regroups the card and is announced', async () => {
  mocks.planBoardList
    .mockResolvedValueOnce(board(plan('EXE-1', 'planned')))
    .mockResolvedValueOnce(board(plan('EXE-1', 'approved')))
    .mockResolvedValueOnce(board(plan('EXE-1', 'reviewing')));
  await render();

  await advance(PLAN_POLL_MS);

  expect(state.items[0]?.lane).toBe('approved');
  expect(state.announcement).toBe('EXE-1 moved to To do.');

  await advance(PLAN_POLL_MS);

  expect(state.items[0]?.lane).toBe('reviewing');
  expect(state.announcement).toBe('EXE-1 moved to In review.');
});

test('drops a response that arrives after the repository changed', async () => {
  let resolveFirst: (value: PlanBoard) => void = () => undefined;
  mocks.planBoardList
    .mockReturnValueOnce(new Promise<PlanBoard>((resolve) => { resolveFirst = resolve; }))
    .mockResolvedValueOnce(board(plan('EXE-9', 'done')));
  await render();

  repositoryId = 'repo_2';
  await render();
  await act(async () => resolveFirst(board(plan('EXE-1', 'planned'))));

  expect(state.items.map((item) => item.id)).toEqual(['EXE-9']);
});

test('ignores a queued run event from the previous repository', async () => {
  mocks.planBoardList.mockImplementation(async (id: string) => board(
    plan(id === 'repo_1' ? 'EXE-1' : 'EXE-2', 'planned'),
  ));
  await render();
  const previousRunChanged = runChanged;

  repositoryId = 'repo_2';
  await render();
  await act(async () => { previousRunChanged?.(); });

  expect(mocks.planBoardList.mock.calls).toEqual([['repo_1'], ['repo_2']]);
  expect(state.items[0]?.id).toBe('EXE-2');
});

test('never runs two requests at once and refreshes once more afterwards', async () => {
  let resolveFirst: (value: PlanBoard) => void = () => undefined;
  mocks.planBoardList
    .mockReturnValueOnce(new Promise<PlanBoard>((resolve) => { resolveFirst = resolve; }))
    .mockResolvedValue(board(plan('EXE-1', 'done')));
  await render();

  await advance(PLAN_POLL_MS * 2);
  await act(async () => { runChanged?.(); });
  expect(mocks.planBoardList).toHaveBeenCalledTimes(1);

  await act(async () => resolveFirst(board()));
  expect(mocks.planBoardList).toHaveBeenCalledTimes(2);
  expect(state.items[0]?.lane).toBe('done');
});

test('refreshes from run changes, keeps the last snapshot on failure, and recovers', async () => {
  mocks.planBoardList
    .mockResolvedValueOnce(board(plan('EXE-1', 'planned')))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(board(plan('EXE-1', 'building')));
  await render();

  await act(async () => { runChanged?.(); });
  expect(state.status).toBe('error');
  expect(state.items[0]?.lane).toBe('planned');

  await act(async () => { await state.refresh(); });
  expect(state.status).toBe('ready');
  expect(state.items[0]?.lane).toBe('building');
});

test('does nothing without a repository and removes its listeners on unmount', async () => {
  repositoryId = null;
  await render();
  await advance(PLAN_POLL_MS * 2);
  expect(mocks.planBoardList).not.toHaveBeenCalled();
  expect(state.status).toBe('idle');

  repositoryId = 'repo_1';
  mocks.planBoardList.mockResolvedValue(board());
  await render();
  await act(async () => root.unmount());
  expect(mocks.off).toHaveBeenCalledOnce();
  const calls = mocks.planBoardList.mock.calls.length;
  await advance(PLAN_POLL_MS * 2);
  expect(mocks.planBoardList.mock.calls.length).toBe(calls);
  root = createRoot(host);
});

test('polling an empty board never flashes the loading skeleton', async () => {
  // Like a real host call, each answer takes time, so an intermediate state renders.
  mocks.planBoardList.mockImplementation(() => new Promise<PlanBoard>((resolve) => {
    setTimeout(() => resolve(board()), 100);
  }));
  await render();
  await advance(100);
  expect(state.status).toBe('ready');
  seenStatuses.length = 0;

  // Stop exactly at the poll tick, while its answer is still in flight.
  await advance(PLAN_POLL_MS - 100);
  await advance(100);

  expect(mocks.planBoardList).toHaveBeenCalledTimes(2);
  expect(seenStatuses).not.toContain('loading');
});

test('keeps the first load error visible while a poll retries', async () => {
  let resolveRetry: (value: PlanBoard) => void = () => undefined;
  mocks.planBoardList.mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(new Promise<PlanBoard>((resolve) => { resolveRetry = resolve; }));
  await render();
  expect(state.status).toBe('error');

  await advance(PLAN_POLL_MS);
  expect(state.status).toBe('error');

  await act(async () => resolveRetry(board()));
  expect(state.status).toBe('ready');
});

test('an identical poll keeps the same plan objects so cards do not re-render', async () => {
  mocks.planBoardList.mockImplementation(async () => board(plan('EXE-1', 'planned')));
  await render();
  const first = state.items;

  await advance(PLAN_POLL_MS);

  expect(mocks.planBoardList).toHaveBeenCalledTimes(2);
  expect(state.items).toBe(first);
});
