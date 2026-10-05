import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarRepositoryGroup } from '../SidebarRepositoryGroup.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../SidebarDevWorkspace.js', () => ({ SidebarDevWorkspace: () => null }));

test('the empty project action and plus button share creation, and the action disappears with a tree', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onCreate = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (threads: Thread[]) => act(async () => root.render(
    <SidebarRepositoryGroup
      repository={{ id: '42', name: '42', path: '/project', baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1 }}
      threads={threads}
      activeThreadId={null}
      onNavigate={vi.fn()}
      onCreateThread={onCreate}
      onRemoveThread={vi.fn()}
      onDeleteRepository={vi.fn()}
      orchestrationRuns={new Map()}
      orchestrationAgents={new Map()}
    />,
  ));
  try {
    await render([]);
    expect(host.textContent).not.toContain('New workspace');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Expand 42"]')!.click());
    const emptyAction = host.querySelector<HTMLButtonElement>('[aria-label="Create work tree in 42"]')!;
    expect(emptyAction.textContent).toContain('New workspace');
    expect(emptyAction.textContent).toContain('Create an isolated worktree');
    expect(emptyAction.className).toContain('border-dashed');
    expect(emptyAction.querySelector('[data-icon="xsm"]')).not.toBeNull();
    const infoBadge = emptyAction.querySelector<HTMLElement>('kbd')!;
    expect(infoBadge).not.toBeNull();
    expect(infoBadge.textContent).toBe('i');
    await act(async () => infoBadge.click());
    expect(onCreate).not.toHaveBeenCalled();
    await act(async () => emptyAction.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New workspace in 42"]')!.click());
    expect(onCreate).toHaveBeenCalledTimes(2);
    await render([{ id: 'tree', repositoryId: '42', title: 'QA tree', branch: 'tree', worktreePath: '/project/tree', state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 }]);
    expect(host.textContent).not.toContain('New workspace');
    await render([]);
    expect(host.textContent).toContain('New workspace');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
