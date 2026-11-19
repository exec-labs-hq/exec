import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, test, vi } from 'vitest';
import { ArchiveSettingsPage } from '../ArchiveSettingsPage.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  remove: vi.fn(),
  loadTasks: vi.fn(),
  removeTask: vi.fn(),
  restore: vi.fn(),
  restoreTask: vi.fn(),
}));
vi.mock('../../../../platform/tauri/projects/workspace.js', () => ({
  loadArchivedWorkspace: mocks.load,
}));
vi.mock('../../../../platform/tauri/projects/archive.js', () => ({
  deleteArchivedWorktree: mocks.remove,
  restoreArchivedWorktree: mocks.restore,
}));
vi.mock('../../../../platform/tauri/harness/tasks.js', () => ({
  loadArchivedTasks: mocks.loadTasks,
  deleteArchivedTask: mocks.removeTask,
  restoreArchivedTask: mocks.restoreTask,
}));
beforeEach(() =>
  mocks.loadTasks.mockResolvedValue({
    scopeId: 'task-scope',
    tasks: [],
    nextCursor: null,
  }),
);
vi.mock('@astryxdesign/core/AlertDialog', () => ({
  AlertDialog: ({
    isOpen,
    title,
    description,
    onAction,
    onOpenChange,
  }: {
    isOpen: boolean;
    title: string;
    description: string;
    onAction: () => void;
    onOpenChange: (open: boolean) => void;
  }) =>
    isOpen ? (
      <div role="alertdialog">
        <h2>{title}</h2>
        <p>{description}</p>
        <button onClick={() => onOpenChange(false)}>Cancel</button>
        <button onClick={onAction}>Confirm delete</button>
      </div>
    ) : null,
}));

function fixture(): Workspace {
  return {
    version: 1,
    repositories: [
      {
        id: 'repo',
        name: 'Project',
        path: '/project',
        baseBranch: 'main',
        origin: 'local',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    threads: ['one', 'two'].map((id) => ({
      id,
      repositoryId: 'repo',
      title: `${id} work tree`,
      branch: id,
      worktreePath: `/project/${id}`,
      state: 'archived',
      archiveCommit: 'commit',
      archivedAt: 1,
      lastActive: 1,
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    })),
  };
}

test('filters tasks independently from numeric project IDs and deletes only the captured kind', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const workspace = fixture();
  workspace.repositories[0]!.id = '42';
  workspace.repositories[0]!.name = '42';
  workspace.threads[0]!.repositoryId = '42';
  workspace.threads[0]!.id = '42';
  mocks.load.mockResolvedValue(workspace);
  mocks.removeTask.mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue(undefined);
  mocks.loadTasks.mockResolvedValue({
    scopeId: 'shared',
    tasks: [
      {
        conversationId: '42',
        scopeId: 'shared',
        title: 'Standalone task',
        state: 'closed',
        updatedAt: 2,
        archivedAt: 2,
        harnessDisplayName: null,
        modelDisplayName: null,
      },
    ],
    nextCursor: null,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (b) =>
          b.textContent === label || b.getAttribute('aria-label') === label,
      );
      expect(button).toBeTruthy();
      button?.click();
    });
  try {
    await act(async () => root.render(<ArchiveSettingsPage />));
    expect(host.querySelectorAll('tbody tr')).toHaveLength(3);
    await act(async () =>
      (
        host.querySelector(
          'tbody tr:first-child input[type="checkbox"]',
        ) as HTMLInputElement
      ).click(),
    );
    await click('Bots');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(host.querySelectorAll('input:checked')).toHaveLength(0);
    await click('Delete Standalone task');
    expect(host.textContent).toContain('Delete archived task?');
    await click('Confirm delete');
    expect(mocks.removeTask).toHaveBeenCalledExactlyOnceWith('42');
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(host.textContent).toContain('No archived bots or earlier tasks');
    await click('Projects');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    await click('Delete one work tree');
    await click('Confirm delete');
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('42');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
  }
});
