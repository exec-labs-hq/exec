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

test('distinguishes saved snapshots from already missing folders without claiming lost changes were saved', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const workspace: Workspace = {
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
    threads: ['saved', 'missing'].map((id) => ({
      id,
      repositoryId: 'repo',
      title: `${id} work tree`,
      branch: id,
      worktreePath: `/project/${id}`,
      state: 'archived',
      archiveCommit: id === 'saved' ? 'commit' : null,
      archivedAt: 1,
      lastActive: 1,
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    })),
  };
  mocks.load.mockResolvedValue(workspace);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ArchiveSettingsPage />));
    expect(host.textContent).toContain('saved work tree');
    expect(host.textContent).toContain('missing work tree');
    expect(
      host.textContent?.match(
        /Folder was already missing; chat history kept\./g,
      ),
    ).toHaveLength(1);
    expect(host.textContent).not.toContain('Their saved changes are kept here');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  }
});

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

test('individual deletion requires confirmation, cancel keeps data and busy state prevents duplicate submission', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.load.mockResolvedValue(fixture());
  let finish!: () => void;
  mocks.remove.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (item) =>
          item.getAttribute('aria-label') === label ||
          item.textContent === label,
      );
      expect(button).toBeTruthy();
      (button as HTMLButtonElement).click();
    });
  try {
    await act(async () => root.render(<ArchiveSettingsPage />));
    await click('Delete one work tree');
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(mocks.remove).not.toHaveBeenCalled();
    await click('Cancel');
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await click('Delete one work tree');
    await click('Confirm delete');
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('one');
    expect(
      Array.from(host.querySelectorAll('input,button')).every(
        (node) => node.matches(':disabled') || node.closest('fieldset[disabled]'),
      ),
    ).toBe(true); // a disabled fieldset disables its controls; happy-dom's :disabled ignores that
    await click('Delete two work tree');
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(host.querySelector('tbody')?.textContent).not.toContain(
      'one work tree',
    );
    expect(host.textContent).toContain('two work tree');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
  }
});

test('select all supports mixed selection and bulk deletion retains failures for retry', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.load.mockResolvedValue(fixture());
  mocks.remove
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('failure'))
    .mockResolvedValueOnce(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (text: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (item) => item.textContent === text,
      );
      expect(button).toBeTruthy();
      (button as HTMLButtonElement).click();
    });
  try {
    await act(async () => root.render(<ArchiveSettingsPage />));
    await act(async () =>
      (
        host.querySelector(
          'tbody tr:first-child input[type="checkbox"]',
        ) as HTMLInputElement
      ).click(),
    );
    expect(
      (host.querySelector('thead input[type="checkbox"]') as HTMLInputElement)
        .indeterminate,
    ).toBe(true);
    await act(async () =>
      (host.querySelector('thead input[type="checkbox"]') as HTMLInputElement).click(),
    );
    expect(host.querySelectorAll('input:checked')).toHaveLength(3);
    await click('Delete selected (2)');
    expect(host.textContent).toContain('Delete 2 archived work trees?');
    expect(mocks.remove).not.toHaveBeenCalled();
    await click('Confirm delete');
    expect(mocks.remove.mock.calls).toEqual([['one'], ['two']]);
    expect(host.querySelector('tbody')?.textContent).not.toContain(
      'one work tree',
    );
    expect(host.textContent).toContain('two work tree');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not delete one item',
    );
    expect(
      (
        host.querySelector(
          'tbody input[type="checkbox"]',
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    await click('Delete selected (1)');
    await click('Confirm delete');
    expect(host.textContent).toContain('No archived items');
    expect(host.querySelector('table')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
  }
});
