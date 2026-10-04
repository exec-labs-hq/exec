import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), preview: { value: false } }));
vi.mock('../../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../../platform/tauri/runtime.js', () => ({
  get isBrowserPreview() { return mocks.preview.value; },
}));

import { reviewPlanList, reviewWorkspaceList } from '../reports.js';

beforeEach(() => {
  mocks.invokeFinite.mockReset();
  mocks.preview.value = false;
});

test('each list calls its operation with snake_case names and no path', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ plan_folder: 'EXE-1-a', reports: [] }).mockResolvedValueOnce({ reports: [] });

  await expect(reviewWorkspaceList('repo-1', 'thread-1')).resolves.toEqual({ planFolder: 'EXE-1-a', reports: [] });
  await expect(reviewPlanList('repo-1', 'EXE-1-a')).resolves.toEqual([]);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['review_workspace_list', { repository_id: 'repo-1', thread_id: 'thread-1' }],
    ['review_plan_list', { repository_id: 'repo-1', folder: 'EXE-1-a' }],
  ]);
});

test('a malformed response is an error, and the browser preview has no reviews', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ reports: 'none' });
  await expect(reviewPlanList('repo-1', 'EXE-1-a')).rejects.toThrow('reports is malformed.');

  mocks.preview.value = true;
  await expect(reviewWorkspaceList('repo-1', 'thread-1')).resolves.toEqual({ planFolder: null, reports: [] });
  await expect(reviewPlanList('repo-1', 'EXE-1-a')).resolves.toEqual([]);
  expect(mocks.invokeFinite).toHaveBeenCalledTimes(1);
});
