import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Repository, Thread } from '../../../../entities/workspace/model/workspace.js';
import { SidebarRepositoryGroup } from '../SidebarRepositoryGroup.js';

vi.mock('../useThreadSessions.js', () => ({
  useThreadSessions: () => ({ sessions: [], counts: { total: 0 } }),
}));
vi.mock('../../../../platform/tauri/git/workspace.js', () => ({ getGitStatus: async () => [] }));
vi.mock('../../../orchestration/api/sessions.js', () => ({ orchestrationThreadSessionSeen: async () => undefined }));
vi.mock('../../../loops/public.js', () => ({ LoopWorkspaceSidebarMark: () => null, LoopWorkspacePausedAction: () => null }));

const repo = { id: 'repo-1', name: 'Alpha' } as Repository;
const mk = (id: string, branch: string): Thread => ({ id, repositoryId: 'repo-1', title: branch, branch, worktreePath: `/tmp/${id}`, state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 }) as Thread;
const threads = [mk('t1', 'first-tree'), mk('t2', 'second-tree')];
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const render = (activeThreadId: string | null) => act(async () => root.render(
  <SidebarRepositoryGroup repository={repo} threads={threads} activeThreadId={activeThreadId} onNavigate={vi.fn()} onCreateThread={vi.fn()} onRemoveThread={vi.fn()} onDeleteRepository={vi.fn()} />,
));
const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-label$="Alpha"][aria-expanded]')!;
const current = () => [...host.querySelectorAll('[aria-current]')];

test('stays collapsed with no owned active thread', async () => {
  await render('other');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  expect(current()).toHaveLength(0);
});

test('starts expanded and selected when the active thread is owned on mount', async () => {
  await render('t2');
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(current()).toHaveLength(1);
  expect(current()[0]?.textContent).toContain('second-tree');
});

test('expands when the active thread later enters the group', async () => {
  await render(null);
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await render('t1');
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(current()[0]?.textContent).toContain('first-tree');
});

test('manual collapse persists until a different destination enters', async () => {
  await render('t1');
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await render('t1');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await render('other');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await render('t2');
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
});

test('only the actually active row is current, not the fallback first row', async () => {
  await render('t1');
  await act(async () => toggle().click());
  await act(async () => toggle().click());
  expect(current()).toHaveLength(1);
  await render('t2');
  expect(current()).toHaveLength(1);
  expect(current()[0]?.textContent).toContain('second-tree');
});
