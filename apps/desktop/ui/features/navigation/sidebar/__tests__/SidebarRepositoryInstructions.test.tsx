import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Repository, Thread } from '../../../../entities/workspace/model/workspace.js';
import { SidebarRepositoryGroup } from '../SidebarRepositoryGroup.js';

vi.mock('../../../instructions/public.js', () => ({
  InstructionsDialog: ({ threadId, subject, onClose }: { threadId: string; subject: string; onClose: () => void }) => (
    <div data-testid="instructions" data-thread={threadId} data-subject={subject}>
      <span>Project instructions</span>
      <span>{subject}</span>
      <button type="button" onClick={onClose}>close</button>
    </div>
  ),
}));
vi.mock('../SidebarDevWorkspace.js', () => ({ SidebarDevWorkspace: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const repository: Repository = { id: 'r1', name: 'Exec', path: '/p', baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1 };
const thread = (id: string): Thread => ({ id, repositoryId: 'r1', title: id, branch: 'main', worktreePath: `/p/${id}`, state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 });

const render = (threads: Thread[], activeThreadId: string | null) => act(async () => root.render(
  <SidebarRepositoryGroup repository={repository} threads={threads} activeThreadId={activeThreadId}
    onNavigate={vi.fn()} onCreateThread={vi.fn()} onRemoveThread={vi.fn()} onDeleteRepository={vi.fn()} />,
));
const open = () => host.querySelector<HTMLButtonElement>('button[aria-label="Instructions for Exec"]');

test('Instructions opens the box for the worktree the person is in', async () => {
  await render([thread('a'), thread('b')], 'b');
  await act(async () => open()!.click());
  const dialog = host.querySelector('[data-testid=instructions]');
  expect(dialog?.getAttribute('data-thread')).toBe('b');
  expect(dialog?.textContent).toContain('Exec / main');
  await act(async () => dialog!.querySelector('button')!.click());
  expect(host.querySelector('[data-testid=instructions]')).toBeNull();
});

test('with no active worktree it uses the first one, and a project without worktrees has no button', async () => {
  await render([thread('a'), thread('b')], null);
  await act(async () => open()!.click());
  expect(host.querySelector('[data-testid=instructions]')?.getAttribute('data-thread')).toBe('a');
  await render([], null);
  expect(open()).toBeNull();
});

test('the box keeps its worktree when the active tab changes while it is open', async () => {
  await render([thread('a'), thread('b')], 'a');
  await act(async () => open()!.click());
  await render([thread('a'), thread('b')], 'b');
  expect(host.querySelector('[data-testid=instructions]')?.getAttribute('data-thread')).toBe('a');
});

test('omits branch separator when branch is empty and closes when all threads are removed', async () => {
  await render([{ ...thread('a'), branch: '' }], 'a');
  await act(async () => open()!.click());
  const dialog = host.querySelector('[data-testid=instructions]');
  expect(dialog).not.toBeNull();
  expect(dialog?.getAttribute('data-subject')).toBe('Exec');
  expect(dialog?.getAttribute('data-subject')).not.toContain(' / ');
  expect(document.body.textContent).toContain('Project instructions');

  await render([], null);
  expect(host.querySelector('[data-testid=instructions]')).toBeNull();
  expect(document.body.textContent).not.toContain('Project instructions');
});
