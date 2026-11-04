import { afterEach, expect, test, vi } from 'vitest';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  getMockWorkspace: vi.fn(),
}));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../files/preview.js', () => ({ getMockWorkspace: mocks.getMockWorkspace }));

const previewWorkspace = (): Workspace => ({
  version: 1,
  repositories: [{
    id: 'repository_1',
    name: 'Exec',
    path: '/projects/exec',
    baseBranch: 'main',
    origin: 'local',
    color: 'var(--color-act)',
    createdAt: 1,
    updatedAt: 1,
  }],
  threads: [],
});

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview preserves project operation snapshots and mock workspace updates', async () => {
  const workspace = previewWorkspace();
  mocks.getMockWorkspace.mockResolvedValue(workspace);
  vi.spyOn(Date, 'now').mockReturnValue(123);
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-0000-0000-000000000001');
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const api = await import('../starts.js');

  await expect(api.checkScaffoldRequirements('nextjs')).resolves.toEqual({
    nodeAvailable: true,
    pythonAvailable: true,
    installer: 'homebrew',
  });
  await expect(api.startInstallScaffoldRequirement('node', 'homebrew')).resolves.toMatchObject({
    id: '00000000-0000-0000-0000-000000000001', kind: 'install_runtime', state: 'succeeded', phase: 'complete',
    message: 'Installation complete.', startedAtMs: 123, lastProgressAtMs: 123,
  });
  await expect(api.startClone('https://example.test/clone.git', '/projects')).resolves.toMatchObject({
    kind: 'clone_repository', state: 'succeeded', result: { path: '/projects/clone' },
  });
  await expect(api.startScaffold('starter', '/projects', 'nextjs')).resolves.toMatchObject({
    kind: 'scaffold_repository', state: 'succeeded', result: { path: '/projects/starter' },
  });
  await expect(api.startRegisterRepository('/projects/local')).resolves.toMatchObject({
    kind: 'register_repository', state: 'succeeded', result: { path: '/projects/local' },
  });
  await expect(api.startCreateThreadWorktree('repository_1', '  ')).resolves.toMatchObject({
    kind: 'create_worktree',
    state: 'succeeded',
    result: {
      id: 'wt-00000',
      title: 'Untitled',
      branch: 'wt-00000',
      worktreePath: '/mock/.exec-threads/repository_1/wt-00000',
    },
  });
  await expect(api.startArchiveThreadWorktree('wt-00000')).resolves.toMatchObject({
    kind: 'archive_worktree', state: 'succeeded', result: { threadId: 'wt-00000' },
  });
  expect(workspace.threads[0]).toMatchObject({
    id: 'wt-00000', state: 'archived', archiveCommit: 'mock-archive', archivedAt: 0, updatedAt: 123,
  });
  expect(workspace.repositories.map((repository) => repository.path)).toEqual([
    '/projects/local', '/projects/starter', '/projects/clone', '/projects/exec',
  ]);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native project start calls preserve command literals and payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../starts.js');

  await api.startClone('https://example.test/clone.git', '/projects');
  await api.checkScaffoldRequirements('nextjs');
  await api.startInstallScaffoldRequirement('node', 'homebrew');
  await api.startScaffold('starter', '/projects', 'nextjs');
  await api.startRegisterRepository('/projects/local');
  await api.startCreateThreadWorktree('repository_1', 'New thread');
  await api.startArchiveThreadWorktree('thread_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['start_clone', { url: 'https://example.test/clone.git', location: '/projects' }],
    ['check_scaffold_requirements', { template: 'nextjs' }],
    ['start_install_scaffold_requirement', { requirement: 'node', installer: 'homebrew' }],
    ['start_scaffold', { name: 'starter', parent: '/projects', template: 'nextjs' }],
    ['start_register_repository', { path: '/projects/local' }],
    ['start_create_worktree', { repository_id: 'repository_1', title: 'New thread' }],
    ['start_archive_worktree', { thread_id: 'thread_1' }],
  ]);
});

test('native worktree creation forwards the stable request id only when given', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../starts.js');
  const requestId = '00000000-0000-4000-8000-000000000042';

  await api.startCreateThreadWorktree('repository_1', 'Fix', requestId);
  await api.startCreateThreadWorktree('repository_1', 'Fix', requestId);
  await api.startCreateThreadWorktree('repository_1', 'Fix');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['start_create_worktree', { repository_id: 'repository_1', title: 'Fix', request_id: requestId }],
    ['start_create_worktree', { repository_id: 'repository_1', title: 'Fix', request_id: requestId }],
    ['start_create_worktree', { repository_id: 'repository_1', title: 'Fix' }],
  ]);
});
