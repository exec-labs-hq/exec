import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

import { GOAL_BOARD_PAGE_LIMIT, goalBoardList } from '../api/board.js';

test('board requests one bounded keyset page and decodes the camelCase response', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({
    items: [{
      goal: {
        id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'oauth', key: 'EXE-14',
        title: 'Add OAuth', objective: 'Implement OAuth.', origin: 'chat', planId: null, priority: 'none', version: 1,
        createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
      },
      latestRun: null, lane: 'planning', repository: null, schedule: null, localWorkers: null,
    }],
    nextCursor: 'v1:2:goal_1',
  });

  const page = await goalBoardList('repo_1', 'v1:3:goal_2');
  expect(mocks.invokeFinite).toHaveBeenCalledWith('goal_board_list', {
    repository_id: 'repo_1', cursor: 'v1:3:goal_2', limit: GOAL_BOARD_PAGE_LIMIT,
  });
  expect(page.items[0]?.goal.key).toBe('EXE-14');
  expect(page.nextCursor).toBe('v1:2:goal_1');
});
