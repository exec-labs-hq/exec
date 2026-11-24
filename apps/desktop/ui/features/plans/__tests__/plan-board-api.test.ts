import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), preview: { value: false } }));
vi.mock('../../../platform/tauri/client.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/tauri/client.js')>(),
  invokeFinite: mocks.invokeFinite,
}));
vi.mock('../../../platform/tauri/runtime.js', () => ({
  get isBrowserPreview() { return mocks.preview.value; },
}));

import { planBoardList, planFileRead } from '../api/plans.js';
import { decodePlanBoard, groupPlansByLane, PLAN_BOARD_COLUMNS } from '../model/plan-board.js';

function wireItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    folder: 'EXE-42-port-config',
    id: 'EXE-42',
    kind: 'feature',
    lane: 'planned',
    invalid_reason: null,
    title: 'Websocket port follows the dev server port',
    summary: 'One port source',
    updated_at: '2026-10-02T14:02:00Z',
    thread_id: 'thread_1',
    author_harness_id: 'claude_code',
    workspace_thread_id: 'thread_2',
    checklist_done: 1,
    checklist_total: 3,
    files: [{
      name: 'plan.md', label: 'Plan', topic: null, kind: 'feature', status: 'planned', revision: 'a-1',
      checklist: { done: 1, total: 3, items: [{ id: 'C1', text: 'Add port.ts', done: true }] },
    }, {
      name: 'request.md', label: 'Request', topic: null, kind: 'request', status: null, revision: 'b-2', checklist: null,
    }],
    latest_review: { id: '20261003-143015-ab12', reviewed_at: '2026-10-03T14:30:15Z', open_count: 2, total_count: 3 },
    ...overrides,
  };
}

beforeEach(() => {
  mocks.invokeFinite.mockReset();
  mocks.preview.value = false;
});

test('maps the snake_case wire format onto camelCase fields', () => {
  const board = decodePlanBoard({ project_name: 'Exec', items: [wireItem()], truncated: false });

  expect(board.projectName).toBe('Exec');
  expect(board.items[0]).toMatchObject({
    folder: 'EXE-42-port-config',
    invalidReason: null,
    updatedAt: '2026-10-02T14:02:00Z',
    threadId: 'thread_1',
    authorHarnessId: 'claude_code',
    workspaceThreadId: 'thread_2',
    checklistDone: 1,
    checklistTotal: 3,
    latestReview: { id: '20261003-143015-ab12', reviewedAt: '2026-10-03T14:30:15Z', openCount: 2, totalCount: 3 },
  });
  expect(decodePlanBoard({ project_name: 'Exec', items: [wireItem({ latest_review: null })], truncated: false })
    .items[0]?.latestReview).toBeNull();
  expect(board.items[0]?.files[0]?.checklist?.items[0]).toEqual({ id: 'C1', text: 'Add port.ts', done: true });
  expect(board.items[0]?.files[1]).toMatchObject({ label: 'Request', topic: null, revision: 'b-2', checklist: null });
});

test('rejects an unknown lane, kind, or malformed field instead of guessing', () => {
  for (const bad of [
    wireItem({ lane: 'shipped' }),
    wireItem({ kind: 'epic' }),
    wireItem({ title: 7 }),
    wireItem({ files: 'plan.md' }),
    wireItem({ checklist_total: -1 }),
    wireItem({ latest_review: { id: 'r', reviewed_at: '', open_count: 'two', total_count: 3 } }),
    wireItem({ files: [{ name: 'a.md', label: 'x', topic: null, kind: 'feature', status: null, revision: 'r', checklist: { done: 1, total: 'x', items: [] } }] }),
    wireItem({ files: [{ name: 'a.md', label: 'x', topic: null, kind: 'feature', status: null, checklist: null }] }),
  ]) {
    expect(() => decodePlanBoard({ project_name: 'Exec', items: [bad], truncated: false })).toThrow(/malformed/);
  }
  expect(() => decodePlanBoard({ items: [], truncated: false })).toThrow(/malformed/);
  expect(() => decodePlanBoard(null)).toThrow(/malformed/);
});

test('has six lanes in board order with the design empty copy', () => {
  expect(PLAN_BOARD_COLUMNS.map((column) => column.title)).toEqual(['To do', 'Drafting', 'Planned', 'Building', 'In review', 'Done']);
  expect(PLAN_BOARD_COLUMNS.map((column) => column.empty)).toEqual([
    'No plans ready to start.', 'Nothing drafting.', 'Nothing planned.', 'Nothing building.', 'No plans awaiting review.', 'Nothing done yet.',
  ]);
});

test('groups by lane and keeps the server order inside a lane', () => {
  const { items } = decodePlanBoard({
    project_name: 'Exec',
    truncated: false,
    items: [
      wireItem({ folder: 'EXE-3-c', id: 'EXE-3', lane: 'building' }),
      wireItem({ folder: 'EXE-1-a', id: 'EXE-1', lane: 'planned' }),
      wireItem({ folder: 'EXE-2-b', id: 'EXE-2', lane: 'planned' }),
      wireItem({ folder: 'EXE-4-d', id: 'EXE-4', lane: 'reviewing' }),
    ],
  });

  const grouped = groupPlansByLane(items);
  expect(grouped.planned.map((item) => item.id)).toEqual(['EXE-1', 'EXE-2']);
  expect(grouped.building.map((item) => item.id)).toEqual(['EXE-3']);
  expect(grouped.reviewing.map((item) => item.id)).toEqual(['EXE-4']);
  expect(grouped.drafting).toEqual([]);
});

test('calls each operation with snake_case names and no path', async () => {
  mocks.invokeFinite
    .mockResolvedValueOnce({ project_name: 'Exec', items: [], truncated: false })
    .mockResolvedValueOnce({ text: '# Plan' })
    .mockResolvedValueOnce({ nope: 1 });

  expect((await planBoardList('repo_1')).projectName).toBe('Exec');
  expect(await planFileRead('repo_1', 'EXE-1-a', 'plan.md')).toBe('# Plan');
  await expect(planFileRead('repo_1', 'EXE-1-a', 'plan.md')).rejects.toThrow(/malformed/);

  expect(mocks.invokeFinite.mock.calls.slice(0, 2)).toEqual([
    ['plan_board_list', { repository_id: 'repo_1' }],
    ['plan_file_read', { repository_id: 'repo_1', folder: 'EXE-1-a', file: 'plan.md' }],
  ]);
});

test('the browser preview serves an empty board without calling the host', async () => {
  mocks.preview.value = true;

  expect(await planBoardList('repo_1')).toEqual({ projectName: '', items: [], truncated: false });
  expect(await planFileRead('repo_1', 'EXE-1-a', 'plan.md')).toBe('');
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});
