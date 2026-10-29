import { act } from 'react';
import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Repository, Thread } from '../../../../entities/workspace/model/workspace.js';
import { EMPTY_SESSIONS, type SessionRow, type ThreadSessions } from '../../../orchestration/model/sessions.js';
import { SidebarDevWorkspace } from '../SidebarDevWorkspace.js';
import { SidebarParallelAgentsPill } from '../SidebarParallelAgentsPill.js';
import { SidebarRepositoryPanel } from '../SidebarRepositoryPanel.js';

const sessionsApi = vi.hoisted(() => ({ read: vi.fn(), seen: vi.fn() }));

vi.mock('../../../orchestration/api/sessions.js', () => ({
  orchestrationThreadSessions: sessionsApi.read,
  orchestrationThreadSessionSeen: sessionsApi.seen,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: () => Promise.resolve(() => undefined) }));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: () => Promise.resolve(() => undefined) }));
vi.mock('../../../../components/Modal.js', () => ({
  Modal: ({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) => (
    <div role="dialog" aria-label={title} data-testid="sessions-dialog"><p>{subtitle}</p>{children}</div>
  ),
}));
vi.mock('@astryxdesign/core/AlertDialog', () => ({ AlertDialog: () => null }));
vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => <span /> }));
vi.mock('@astryxdesign/core/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../SidebarRepositoryGroup.js', () => ({
  SidebarRepositoryGroup: ({ threads }: { threads: Thread[] }) => (
    <ul>{threads.map((thread) => <li key={thread.id} data-testid="worktree-row">{thread.worktreePath}</li>)}</ul>
  ),
}));

const repository: Repository = { id: 'r1', name: 'Exec', path: '/repo', baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1 };
const thread = (id: string, worktreePath: string): Thread => ({
  id, repositoryId: 'r1', title: id, branch: id, worktreePath, state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1,
});
const row = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  id, conversationId: `c-${id}`, terminalSlotId: null, harnessId: 'codex', title: `Task ${id}`, roleLabel: 'Chat',
  isolation: 'shared', statusState: 'working', statusLabel: 'Working', ...over,
});
const sessions = (over: Partial<ThreadSessions>): ThreadSessions => ({ ...EMPTY_SESSIONS, ...over });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionsApi.read.mockReset();
  sessionsApi.seen.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const renderWorkspace = (onOpen = vi.fn()) =>
  act(async () => root.render(
    <SidebarDevWorkspace
      repository={repository}
      threads={[thread('t1', '/repo')]}
      activeThreadId="t1"
      onNavigate={vi.fn()}
      onCreateThread={vi.fn()}
      onOpenOrchestrationConversation={onOpen}
      initialGitDiff={null}
    />,
  ));

test('popover_never_renders_more_than_eight_rows', async () => {
  const rows = Array.from({ length: 8 }, (_, i) =>
    row(String(i), i === 0 ? { roleLabel: 'Investigator', isolation: 'worktree', updatedAtMs: Date.now() - 120_000 } : {}),
  );
  sessionsApi.read.mockResolvedValue(sessions({ sessions: rows, counts: { ...EMPTY_SESSIONS.counts, working: 12, total: 12 } }));
  await renderWorkspace();

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelectorAll('li')).toHaveLength(8);
  expect(dialog.textContent).toContain('Show all 12');
  expect(dialog.textContent).toContain('Task 0');
  expect(dialog.textContent).toContain('2m ago');
  expect(dialog.textContent).not.toContain('Investigator -');
});

test('show_all_opens_every_session_of_the_workspace_and_opens_the_one_picked', async () => {
  const everything = Array.from({ length: 12 }, (_, i) => row(String(i), i === 11 ? { statusState: 'failed', statusLabel: 'Failed' } : {}));
  // The sidebar's own read is bounded; only a read that asks for more gets the rest.
  sessionsApi.read.mockImplementation(async (_thread: string, limit?: number) =>
    sessions({ sessions: limit ? everything : everything.slice(0, 8), counts: { ...EMPTY_SESSIONS.counts, working: 11, failedUnseen: 1, total: 12 } }));
  const onOpen = vi.fn();
  await renderWorkspace(onOpen);

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
  const showAll = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Show all 12')!;
  await act(async () => showAll.click());

  expect(document.querySelector('[aria-label="Sessions"][role="dialog"]:not([data-testid])')).toBeNull();
  const all = document.querySelector('[data-testid="sessions-dialog"]')!;
  expect(all.querySelectorAll('li')).toHaveLength(12);
  expect(sessionsApi.read).toHaveBeenCalledWith('t1', 500);

  const failed = [...all.querySelectorAll('button')].find((button) => button.textContent?.includes('Task 11'))!;
  await act(async () => failed.click());
  expect(sessionsApi.seen).toHaveBeenCalledWith('t1', '11');
  expect(onOpen).toHaveBeenCalledWith('t1', 'c-11');
  expect(document.querySelector('[data-testid="sessions-dialog"]')).toBeNull();
});

test('pressing_the_toggle_while_the_popover_is_open_closes_it_and_does_not_reopen_it', async () => {
  sessionsApi.read.mockResolvedValue(sessions({ sessions: [row('a')], counts: { ...EMPTY_SESSIONS.counts, working: 1, total: 1 } }));
  await renderWorkspace();
  const toggle = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;

  await act(async () => toggle.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();

  // A real press is mousedown then click. The outside-press handler must leave the toggle alone.
  await act(async () => {
    toggle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    toggle.click();
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('sessions_dialog_is_not_a_child_of_the_space_y_worktree_list', async () => {
  const everything = Array.from({ length: 12 }, (_, i) => row(String(i)));
  sessionsApi.read.mockResolvedValue(sessions({ sessions: everything, counts: { ...EMPTY_SESSIONS.counts, working: 12, total: 12 } }));
  await renderWorkspace();

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
  await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Show all 12')!.click());

  // `space-y-*` lives in the utilities layer and would override the dialog's `margin: auto`,
  // pinning it to the top of the window.
  const dialog = document.querySelector('[data-testid="sessions-dialog"]')!;
  expect(dialog.closest('[class*="space-y"]')).toBeNull();
});

test('icon_does_not_clear_when_thread_opens, and opening the failed session clears it', async () => {
  const failed = row('f', { statusState: 'failed', statusLabel: 'Failed' });
  sessionsApi.read.mockResolvedValue(sessions({ sessions: [failed], counts: { ...EMPTY_SESSIONS.counts, failedUnseen: 1, total: 1 } }));
  const onOpen = vi.fn();
  await renderWorkspace(onOpen);

  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('Failed');
  expect(sessionsApi.seen).not.toHaveBeenCalled();

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] li button')!.click());
  expect(sessionsApi.seen).toHaveBeenCalledWith('t1', 'f');
  expect(onOpen).toHaveBeenCalledWith('t1', 'c-f');
});

test('sidebar_keeps_one_row_per_parent_worktree_during_rsi_swarm', async () => {
  await act(async () => root.render(
    <SidebarRepositoryPanel
      activeThreadId="t1"
      onDeleteRepository={vi.fn()}
      onOpenLoopRun={vi.fn()}
      onOpenOrchestrationConversation={vi.fn()}
      onRepositoryAction={vi.fn()}
      onRemoveThread={vi.fn()}
      openRepositoryTarget={vi.fn()}
      panels={{ repositoriesCollapsed: false, tasksCollapsed: false }}
      repositoryMenuAnchor={createRef<HTMLButtonElement>()}
      repositoryMenuOpen={false}
      setPanels={vi.fn()}
      setRepositoryMenuOpen={vi.fn()}
      startRepositoryWork={vi.fn()}
      workspace={{
        version: 1,
        repositories: [repository],
        threads: [thread('t1', '/repo'), thread('rsi-a', '/repo/.rsi/run-1/a'), thread('rsi-b', '/repo/.rsi/run-1/b')],
      }}
    />,
  ));
  const rows = [...host.querySelectorAll('[data-testid="worktree-row"]')].map((el) => el.textContent);
  expect(rows).toEqual(['/repo']);
});

test('sidebar_parallel_agents_pill_shows_active_count', async () => {
  const onOpen = vi.fn();
  const render = (count: number) => act(async () => root.render(<SidebarParallelAgentsPill activeCount={count} onOpen={onOpen} />));

  await render(3);
  expect(host.textContent).toBe('3 agents in parallel');
  await act(async () => host.querySelector('button')!.click());
  expect(onOpen).toHaveBeenCalledTimes(1);
  await render(1);
  expect(host.textContent).toBe('1 agent working');
  await render(0);
  expect(host.textContent).toBe('');
});
