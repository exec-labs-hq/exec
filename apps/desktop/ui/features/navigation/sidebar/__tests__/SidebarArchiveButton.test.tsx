import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarDevWorkspace } from '../SidebarDevWorkspace.js';
import type {
  Repository,
  Thread,
} from '../../../../entities/workspace/model/workspace.js';
import { EMPTY_SESSIONS } from '../../../orchestration/model/sessions.js';

vi.mock('@astryxdesign/core/AlertDialog', () => ({
  AlertDialog: ({
    isOpen,
    onOpenChange,
    onAction,
    description,
  }: {
    isOpen: boolean;
    onOpenChange: (open: boolean) => void;
    onAction: () => void;
    description: string;
  }) =>
    isOpen ? (
      <div role="alertdialog">
        <p>{description}</p>
        <button onClick={() => onOpenChange(false)}>Cancel</button>
        <button onClick={onAction}>Confirm archive</button>
      </div>
    ) : null,
}));
vi.mock('../../../orchestration/api/sessions.js', () => ({
  // Only the secondary worktree has a session: one that is quietly idle.
  orchestrationThreadSessions: (threadId: string) =>
    Promise.resolve(
      threadId === 'two'
        ? { ...EMPTY_SESSIONS, counts: { ...EMPTY_SESSIONS.counts, idle: 1, total: 1 } }
        : EMPTY_SESSIONS,
    ),
  orchestrationThreadSessionSeen: () => Promise.resolve(),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: () => Promise.resolve(() => undefined) }));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: () => Promise.resolve(() => undefined) }));
vi.mock('../SidebarAgentPopover.js', () => ({
  SidebarAgentPopover: () => null,
}));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

test('changing the selected tree cancels its open archive confirmation', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const repository: Repository = {
    id: 'repo',
    name: 'Project',
    path: '/project',
    baseBranch: 'main',
    origin: 'local',
    createdAt: 1,
    updatedAt: 1,
  };
  const threads: Thread[] = ['one', 'two'].map((id) => ({
    id,
    repositoryId: 'repo',
    title: id,
    branch: id,
    worktreePath: `/project/${id}`,
    state: 'active',
    lastActive: 1,
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const archive = vi.fn();
  const render = async (activeThreadId: string) =>
    act(async () =>
      root.render(
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId={activeThreadId}
          onNavigate={vi.fn()}
          onCreateThread={vi.fn()}
          onRemoveThread={archive}
          initialGitDiff={null}
        />,
      ),
    );
  try {
    await render('one');
    await act(async () =>
      (
        host.querySelector(
          'button[aria-label="Archive one"]',
        ) as HTMLButtonElement
      ).click(),
    );
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await render('two');
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(archive).not.toHaveBeenCalled();
    expect(
      host.querySelector('button[aria-label="Archive two"]'),
    ).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('only the selected front tree can archive; selection moves the control and cancel keeps it intact', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const repository: Repository = {
    id: 'repo',
    name: 'Project',
    path: '/project',
    baseBranch: 'main',
    origin: 'local',
    createdAt: 1,
    updatedAt: 1,
  };
  const threads: Thread[] = ['one', 'two'].map((id) => ({
    id,
    repositoryId: 'repo',
    title: id,
    branch: id,
    worktreePath: `/project/${id}`,
    state: 'active',
    lastActive: 1,
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const archive = vi.fn();
  const navigate = vi.fn();
  const render = async (activeThreadId: string | null) =>
    act(async () =>
      root.render(
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId={activeThreadId}
          onNavigate={navigate}
          onCreateThread={vi.fn()}
          onRemoveThread={archive}
          initialGitDiff={null}
        />,
      ),
    );
  const click = async (button: Element | null | undefined) => {
    expect(button).toBeTruthy();
    await act(async () => (button as HTMLButtonElement).click());
  };
  const action = (text: string) =>
    Array.from(host.querySelectorAll('[role="alertdialog"] button')).find(
      (button) => button.textContent === text,
    );
  try {
    for (const activeThreadId of [null, 'other-project']) {
      await render(activeThreadId);
      expect(
        host.querySelectorAll('button[aria-label^="Archive "]'),
      ).toHaveLength(0);
    }
    await render('one');
    expect(
      host.querySelectorAll('button[aria-label^="Archive "]'),
    ).toHaveLength(1);
    expect(host.querySelector('button[aria-label="Archive two"]')).toBeNull();
    const secondaryRow = Array.from(host.querySelectorAll('span.truncate'))
      .find((label) => label.textContent === 'two')
      ?.closest('button');
    expect(secondaryRow?.textContent).not.toMatch(/\b\d+\s+agents?\b/);
    expect(secondaryRow?.querySelector('[title^="Idle"]')).not.toBeNull();
    expect(secondaryRow?.querySelector('[role="status"] svg')).not.toBeNull();
    expect(secondaryRow?.querySelector('[tabindex]')).toBeNull();
    await click(host.querySelector('button[aria-label="Archive one"]'));
    expect(host.textContent).toContain(
      'Keep available changes and chat history in Settings > Archive.',
    );
    expect(archive).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await click(action('Cancel'));
    expect(archive).not.toHaveBeenCalled();
    await click(
      Array.from(host.querySelectorAll('span.truncate'))
        .find((label) => label.textContent === 'two')
        ?.closest('button'),
    );
    expect(navigate).toHaveBeenCalledExactlyOnceWith('thread:two');
    await render('two');
    expect(
      host.querySelectorAll('button[aria-label^="Archive "]'),
    ).toHaveLength(1);
    expect(host.querySelector('button[aria-label="Archive one"]')).toBeNull();
    await click(host.querySelector('button[aria-label="Archive two"]'));
    await click(action('Confirm archive'));
    expect(archive).toHaveBeenCalledExactlyOnceWith('two');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('shows five trees including the active tree, then reveals and opens every remaining tree', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const repository: Repository = {
    id: 'repo',
    name: 'Project',
    path: '/project',
    baseBranch: 'main',
    origin: 'local',
    createdAt: 1,
    updatedAt: 1,
  };
  const threads: Thread[] = Array.from({ length: 8 }, (_, index) => ({
    id: `wt-${index}`,
    repositoryId: 'repo',
    title: `Improve project search ${index}`,
    branch: `wt-${index}`,
    worktreePath: `/project/${index}`,
    state: 'active',
    lastActive: 1,
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  const control = (text: string) =>
    Array.from(host.querySelectorAll('button')).find(
      (button) =>
        button.textContent === text ||
        button.querySelector('span.truncate')?.textContent === text,
    );
  try {
    await act(async () =>
      root.render(
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId="wt-7"
          onNavigate={navigate}
          onCreateThread={vi.fn()}
          onRemoveThread={vi.fn()}
          initialGitDiff={null}
        />,
      ),
    );
    expect(host.querySelectorAll('span.truncate')).toHaveLength(5);
    expect(host.textContent).toContain('Improve project search 7');
    expect(host.textContent).not.toContain('Improve project search 6');
    expect(host.textContent).not.toContain('wt-');
    await act(async () => control('Show more (3)')?.click());
    expect(host.querySelectorAll('span.truncate')).toHaveLength(8);
    await act(async () => control('Improve project search 6')?.click());
    expect(navigate).toHaveBeenLastCalledWith('thread:wt-6');
    await act(async () => control('Show less')?.click());
    expect(host.querySelectorAll('span.truncate')).toHaveLength(5);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
