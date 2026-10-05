import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarDevWorkspace } from '../SidebarDevWorkspace.js';
import type {
  Repository,
  Thread,
} from '../../../../entities/workspace/model/workspace.js';

vi.mock('@astryxdesign/core/AlertDialog', () => ({ AlertDialog: () => null }));
vi.mock('../SidebarAgentPopover.js', () => ({
  SidebarAgentPopover: () => null,
}));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

test('empty projects render no local placeholder, and a new empty tree has no stale activity', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const repository: Repository = {
    id: '42',
    name: '42',
    path: '/project',
    baseBranch: 'main',
    origin: 'local',
    createdAt: 1,
    updatedAt: 1,
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = async (threads: Thread[]) =>
    act(async () =>
      root.render(
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId={threads[0]?.id ?? null}
          onNavigate={vi.fn()}
          onCreateThread={vi.fn()}
          onRemoveThread={vi.fn()}
          orchestrationRuns={new Map()}
          orchestrationAgents={new Map()}
          initialGitDiff={null}
        />,
      ),
    );
  try {
    await render([]);
    expect(host.textContent).toBe('');
    expect(host.querySelector('svg')).toBeNull();
    await render([
      {
        id: 'new',
        repositoryId: '42',
        title: 'Fresh project workspace',
        branch: 'new',
        worktreePath: '/project/new',
        state: 'active',
        lastActive: 1,
        pinned: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    expect(host.textContent).toBe('Fresh project workspace');
    expect(host.textContent).not.toContain('No active sessions');
    expect(host.querySelector('[title="Done"]')).toBeNull();
    await render([]);
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
