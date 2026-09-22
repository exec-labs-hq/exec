import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains workspace entry values without native calls', async () => {
  const entries = await import('../entries.js');

  const directory = await entries.readDirectory('/mock/exec');
  await expect(entries.resolveWorkspaceFileLink('thread_1', 'src/main.ts')).resolves.toBeNull();
  await expect(entries.createWorkspaceEntry('thread_1', '/repo/', 'new.ts', 'file')).resolves.toEqual({
    name: 'new.ts',
    path: '/repo/new.ts',
    kind: 'file',
  });
  await expect(entries.renameWorkspaceEntry('thread_1', '/repo/old.ts', 'new.ts')).resolves.toEqual({
    name: 'new.ts',
    path: '/repo/new.ts',
    kind: 'file',
  });
  await entries.copyWorkspaceEntry('thread_1', '/repo/new.ts');
  await entries.trashWorkspaceEntry('thread_1', '/repo/new.ts');
  await entries.revealWorkspaceEntry('thread_1', '/repo/new.ts');

  expect(directory).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: '/mock/exec/constants.ts', content: expect.any(String) }),
  ]));
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native workspace entry calls preserve snake_case wire payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const entries = await import('../entries.js');

  await entries.readDirectory('/repo');
  await entries.resolveWorkspaceFileLink('thread_1', 'src/main.ts');
  await entries.createWorkspaceEntry('thread_1', '/repo', 'new.ts', 'file');
  await entries.renameWorkspaceEntry('thread_1', '/repo/old.ts', 'new.ts');
  await entries.copyWorkspaceEntry('thread_1', '/repo/new.ts');
  await entries.trashWorkspaceEntry('thread_1', '/repo/new.ts');
  await entries.revealWorkspaceEntry('thread_1', '/repo/new.ts');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['read_dir', { path: '/repo' }],
    ['resolve_workspace_file_link', { thread_id: 'thread_1', relative_path: 'src/main.ts' }],
    ['create_workspace_entry', {
      thread_id: 'thread_1',
      parent_path: '/repo',
      name: 'new.ts',
      kind: 'file',
    }],
    ['rename_workspace_entry', { thread_id: 'thread_1', path: '/repo/old.ts', name: 'new.ts' }],
    ['copy_workspace_entry', { thread_id: 'thread_1', path: '/repo/new.ts' }],
    ['trash_workspace_entry', { thread_id: 'thread_1', path: '/repo/new.ts' }],
    ['reveal_workspace_entry', { thread_id: 'thread_1', path: '/repo/new.ts' }],
  ]);
});
