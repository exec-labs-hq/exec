import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  wait: vi.fn(),
  workspace: vi.fn(),
}));
vi.mock('../../client.js', () => ({ invokeFinite: mocks.invoke }));
vi.mock('../operations.js', () => ({ waitForOperation: mocks.wait }));
vi.mock('../../files/preview.js', () => ({
  getMockWorkspace: mocks.workspace,
}));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('native deletion uses the supervised command and waits before reporting success', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const accepted = { id: 'operation-1', state: 'running' };
  mocks.invoke.mockResolvedValue(accepted);
  mocks.wait.mockRejectedValue(new Error('cleanup failed'));
  const { deleteArchivedWorktree } = await import('../archive.js');
  await expect(deleteArchivedWorktree('wt-1')).rejects.toThrow('cleanup failed');
  expect(mocks.invoke).toHaveBeenCalledWith('start_delete_archived_worktree', {
    thread_id: 'wt-1',
  });
  expect(mocks.wait).toHaveBeenCalledWith(accepted);
});

test('preview deletes only an archived tree and preserves active trees', async () => {
  const workspace = {
    threads: [
      { id: 'wt-1', state: 'archived' },
      { id: 'wt-2', state: 'active' },
    ],
  };
  mocks.workspace.mockResolvedValue(workspace);
  const { deleteArchivedWorktree } = await import('../archive.js');
  await expect(deleteArchivedWorktree('wt-2')).rejects.toThrow('Archive unavailable');
  await deleteArchivedWorktree('wt-1');
  expect(workspace.threads).toEqual([{ id: 'wt-2', state: 'active' }]);
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native restore refreshes navigation only after successful durable settlement', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const accepted = { id: 'restore-1', state: 'running' };
  mocks.invoke.mockResolvedValue(accepted);
  let finish!: () => void;
  mocks.wait.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { onArchiveRestored } = await import('../archive-events.js');
  const notify = vi.fn();
  const stop = onArchiveRestored(notify);
  try {
    const { restoreArchivedWorktree } = await import('../archive.js');
    const restoration = restoreArchivedWorktree('42');
    await Promise.resolve();
    expect(notify).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith('start_restore_archived_worktree', {
      thread_id: '42',
    });
    finish();
    await restoration;
    expect(notify).toHaveBeenCalledExactlyOnceWith('project');
  } finally {
    stop();
  }
});

test('restore failures expose reviewed conflict copy without raw Git text or success invalidation', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const accepted = { id: 'restore-2', state: 'running' };
  mocks.invoke.mockResolvedValue(accepted);
  mocks.wait.mockImplementation(async (_accepted, onProgress) => {
    onProgress({
      terminalError: { code: 'archive_branch_in_use', message: 'private/path/raw/git' },
    });
    throw new Error('failed');
  });
  const { onArchiveRestored } = await import('../archive-events.js');
  const notify = vi.fn();
  const stop = onArchiveRestored(notify);
  try {
    const { restoreArchivedWorktree } = await import('../archive.js');
    await expect(restoreArchivedWorktree('42')).rejects.toThrow(
      'Close that work tree before restoring',
    );
    expect(notify).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});
