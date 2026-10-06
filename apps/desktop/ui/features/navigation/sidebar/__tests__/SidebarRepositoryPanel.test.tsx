import { act } from 'react';
import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarRepositoryPanel } from '../SidebarRepositoryPanel.js';
import type { Repository, Workspace } from '../../../../entities/workspace/model/workspace.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../SidebarRepositoryGroup.js', () => ({
  SidebarRepositoryGroup: ({ repository }: { repository: Repository }) => (
    <div data-testid="repo-group">{repository.name}</div>
  ),
}));

test('when no repositories exist, renders the empty project action and clicking triggers setRepositoryMenuOpen', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const setRepositoryMenuOpen = vi.fn();
  const repositoryMenuAnchor = createRef<HTMLButtonElement>();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  const baseWorkspace: Workspace = {
    version: 1,
    repositories: [],
    threads: [],
  };

  const render = (repositories: Repository[]) => act(async () => root.render(
    <SidebarRepositoryPanel
      activeThreadId={null}
      onDeleteRepository={vi.fn()}
      onOpenLoopRun={vi.fn()}
      onOpenOrchestrationConversation={vi.fn()}
      onRepositoryAction={vi.fn()}
      onRemoveThread={vi.fn()}
      openRepositoryTarget={vi.fn()}
      orchestrationAgents={new Map()}
      orchestrationRuns={new Map()}
      panels={{ repositoriesCollapsed: false, tasksCollapsed: false }}
      repositoryMenuAnchor={repositoryMenuAnchor}
      repositoryMenuOpen={false}
      setPanels={vi.fn()}
      setRepositoryMenuOpen={setRepositoryMenuOpen}
      startRepositoryWork={vi.fn()}
      workspace={{ ...baseWorkspace, repositories }}
    />,
  ));

  try {
    await render([]);
    const emptyAction = host.querySelector<HTMLButtonElement>('[aria-label="Create Project"]');
    expect(emptyAction).not.toBeNull();
    expect(emptyAction!.textContent).toContain('New Project');
    expect(emptyAction!.textContent).toContain('Add a project to start');
    expect(emptyAction!.className).toContain('border-dashed');
    expect(emptyAction!.querySelector('[data-icon="xsm"]')).not.toBeNull();
    expect(emptyAction!.querySelector('kbd')).toBeNull();

    await act(async () => emptyAction!.click());
    expect(setRepositoryMenuOpen).toHaveBeenCalledTimes(1);

    await render([{
      id: 'repo-1',
      name: 'Project 1',
      path: '/path/repo1',
      baseBranch: 'main',
      origin: 'local',
      createdAt: 1,
      updatedAt: 1,
    }]);

    expect(host.querySelector('[aria-label="Create Project"]')).toBeNull();
    expect(host.querySelector('[data-testid="repo-group"]')?.textContent).toBe('Project 1');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
