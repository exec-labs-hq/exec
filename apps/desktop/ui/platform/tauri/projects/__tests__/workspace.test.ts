import { afterEach, expect, test, vi } from 'vitest';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';

const mocks = vi.hoisted(() => ({
  getMockWorkspace: vi.fn(),
  invokeFinite: vi.fn(),
}));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../files/preview.js', () => ({ getMockWorkspace: mocks.getMockWorkspace }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves active-worktree filtering without a host call', async () => {
  const workspace: Workspace = {
    version: 1,
    repositories: [],
    threads: [
      {
        id: 'active_1',
        repositoryId: 'repository_1',
        title: 'Active',
        branch: 'active',
        worktreePath: '/projects/active',
        state: 'active',
        lastActive: 2,
        pinned: false,
        createdAt: 1,
        updatedAt: 2,
      },
      {
        id: 'archived_1',
        repositoryId: 'repository_1',
        title: 'Archived',
        branch: 'archived',
        worktreePath: '/projects/archived',
        state: 'archived',
        lastActive: 1,
        pinned: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
  mocks.getMockWorkspace.mockResolvedValue(workspace);
  const api = await import('../workspace.js');

  await expect(api.loadWorkspace()).resolves.toEqual({
    ...workspace,
    threads: [workspace.threads[0]],
  });
  await expect(api.loadArchivedWorkspace()).resolves.toEqual({
    ...workspace,
    threads: [workspace.threads[1]],
  });
  await expect(api.getRepositoryDefaults()).resolves.toEqual({ repositoriesRoot: '/mock/exec/repositories' });
  await expect(api.deleteRepository('repository_1')).resolves.toBeUndefined();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native workspace hydration retains its finite command literal', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({ version: 1, repositories: [], threads: [] });
  const api = await import('../workspace.js');

  await api.loadWorkspace();
  await api.loadArchivedWorkspace();
  await api.getRepositoryDefaults();
  await api.deleteRepository('repository_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['load_workspace'],
    ['load_workspace', { include_archived: true }],
    ['get_repository_defaults'],
    ['delete_repository', { repository_id: 'repository_1' }],
  ]);
});
