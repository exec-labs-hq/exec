import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { ArchiveSettingsPage } from '../ArchiveSettingsPage.js';
import { ArchiveRestoreError } from '../../../../platform/tauri/projects/archive-errors.js';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  tasks: vi.fn(),
  restore: vi.fn(),
  restoreTask: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../../../platform/tauri/projects/workspace.js', () => ({
  loadArchivedWorkspace: mocks.load,
}));
vi.mock('../../../../platform/tauri/projects/archive.js', () => ({
  deleteArchivedWorktree: mocks.remove,
  restoreArchivedWorktree: mocks.restore,
}));
vi.mock('../../../../platform/tauri/harness/tasks.js', () => ({
  loadArchivedTasks: mocks.tasks,
  deleteArchivedTask: mocks.remove,
  restoreArchivedTask: mocks.restoreTask,
}));
vi.mock('@astryxdesign/core/AlertDialog', () => ({ AlertDialog: () => null }));
afterEach(() => vi.resetAllMocks());

function seed() {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.load.mockResolvedValue({
    version: 1,
    repositories: [
      {
        id: '42',
        name: '42',
        path: '/repo',
        baseBranch: 'main',
        origin: 'local',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    threads: [
      {
        id: '42',
        repositoryId: '42',
        title: 'Saved work tree',
        branch: 'branch',
        worktreePath: '/repo/wt',
        state: 'archived',
        archiveCommit: 'snapshot',
        archivedAt: 1,
        lastActive: 1,
        pinned: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  mocks.tasks.mockResolvedValue({
    scopeId: 'task-scope',
    tasks: [
      {
        conversationId: '42',
        scopeId: 'task-scope',
        title: 'Saved task',
        state: 'closed',
        updatedAt: 1,
        archivedAt: 1,
        harnessDisplayName: null,
        modelDisplayName: null,
      },
    ],
    nextCursor: null,
  });
}

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ArchiveSettingsPage />));
  return {
    host,
    async click(label: string) {
      await act(async () => {
        const button = Array.from(host.querySelectorAll('button')).find(
          (node) => node.getAttribute('aria-label') === label || node.textContent === label,
        );
        expect(button).toBeTruthy();
        button!.click();
      });
    },
    async close() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test('unarchive uses typed IDs, blocks duplicates and removes only the successfully restored item', async () => {
  seed();
  let finish!: () => void;
  mocks.restore.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  mocks.restoreTask.mockResolvedValue(undefined);
  const page = await mount();
  try {
    await act(async () => (page.host.querySelector('thead input') as HTMLInputElement).click());
    await page.click('Unarchive Saved work tree');
    await page.click('Unarchive Saved task');
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('42');
    expect(mocks.restoreTask).not.toHaveBeenCalled();
    expect(page.host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(page.host.textContent).toContain('Unarchiving...');
    expect(page.host.textContent).not.toContain('Deleting...');
    await act(async () => finish());
    expect(page.host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(page.host.textContent).toContain('1 selected');
    await page.click('Unarchive Saved task');
    expect(mocks.restoreTask).toHaveBeenCalledExactlyOnceWith('42');
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(page.host.textContent).toContain('No archived items');
  } finally {
    await page.close();
  }
});

test('failed restores keep the item and selection, give safe recovery copy and allow retry', async () => {
  seed();
  mocks.restore
    .mockRejectedValueOnce(new ArchiveRestoreError('archive_folder_exists'))
    .mockResolvedValueOnce(undefined);
  const page = await mount();
  try {
    await act(async () => (page.host.querySelector('thead input') as HTMLInputElement).click());
    await page.click('Unarchive Saved work tree');
    expect(page.host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(page.host.textContent).toContain('2 selected');
    expect(page.host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Move it before unarchiving',
    );
    await page.click('Unarchive Saved work tree');
    expect(mocks.restore).toHaveBeenCalledTimes(2);
    expect(page.host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await page.close();
  }
});
