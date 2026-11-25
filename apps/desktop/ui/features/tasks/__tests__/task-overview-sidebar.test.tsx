import { expect, test, vi } from 'vitest';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import { OVERVIEW_EMPTY } from '../components/TaskOverview.js';
import { click, h, panel, props, remount, render, tabs, toggleSidebar, useTaskPageHarness, viewer } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

useTaskPageHarness();

const files: readonly PanelInventoryItem[] = [
  { resourceId: 'doc-1', kind: 'document', title: 'Report', state: 'saved', claim: null },
];
const text = (): string => panel()!.textContent ?? '';
const focus = (): string => h.host.querySelector('[data-testid="focus"]')!.textContent ?? '';

test('a task opens on a narrow overview, and the title bar toggle hides and shows it without touching either rail', async () => {
  const onViewerOpened = vi.fn();
  await render(props({ onViewerOpened }));
  expect(h.presentation!.sidebar).toMatchObject({ open: true });
  expect(text()).toContain(OVERVIEW_EMPTY);
  expect(panel()!.closest('[style]')!.getAttribute('style')).toContain('width: 320px');
  expect(h.presentation).toMatchObject({ hideComposer: false, composerRightInset: 321 });
  await toggleSidebar();
  expect(panel()).toBeNull();
  expect(h.presentation).toMatchObject({ composerRightInset: 0, sidebar: { open: false } });
  await toggleSidebar();
  expect(panel()).not.toBeNull();
  expect(onViewerOpened).not.toHaveBeenCalled();
});

test('a saved choice is kept: a hidden sidebar stays hidden next time, and a narrow window never opens it by itself', async () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  await render(props({ storage }));
  await toggleSidebar();
  await render(props({ storage, conversationId: 'chat-2' }));
  expect(panel()).not.toBeNull();
  await render(props({ storage }));
  expect(panel()).toBeNull();
  h.width = 600;
  await render(props({ storage, conversationId: 'chat-3' }));
  expect(panel()).toBeNull();
  expect(h.presentation).toMatchObject({ sidebar: { open: false } });
});

test('the overview leads with what needs the person, then lists the work', async () => {
  await render(props());
  await click('announce-work');
  expect(panel()!.querySelector('section[aria-label="Needs you"]')!.textContent).toContain('Park or beach?');
  const work = panel()!.querySelector('section[aria-label="Workers"]')!;
  expect(work.querySelector('img')).not.toBeNull();
  expect(work.textContent).toContain('1 needs you, 1 working');
  expect(work.textContent).toContain('Draft the checklist');
  expect(text()).not.toContain(OVERVIEW_EMPTY);
});

test('choosing a worker asks the chat to bring its row into view, once', async () => {
  await render(props());
  await click('announce-work');
  await click('Answer Pick a venue');
  expect(focus()).toBe('w-ask');
  await click('row-focused');
  expect(focus()).toBe('');
  await click('Draft the checklistWorking');
  expect(focus()).toBe('w-run');
});

test('in a narrow window choosing a worker returns to the chat that shows it', async () => {
  h.width = 600;
  await render(props());
  await click('announce-work');
  await toggleSidebar();
  expect(panel()).not.toBeNull();
  await click('Answer Pick a venue');
  expect(panel()).toBeNull();
  expect(focus()).toBe('w-ask');
});

test('the file list refreshes itself when the chat sees a result or a draft result becomes saved, and has no refresh button', async () => {
  const list = vi.fn(async () => files);
  await render(props({ inventory: { list } }));
  expect(list).toHaveBeenCalledTimes(1);
  expect(text()).toContain('Report');
  expect([...panel()!.querySelectorAll('button')].some((b) => b.textContent === 'Refresh')).toBe(false);
  await click('observe-draft');
  expect(list).toHaveBeenCalledTimes(2);
  await click('observe');
  expect(list).toHaveBeenCalledTimes(3);
  await click('observe');
  expect(list).toHaveBeenCalledTimes(3);
});

test('saving a draft artifact in the split-screen viewer refreshes the file list so closing the viewer no longer shows Draft', async () => {
  let state: 'draft' | 'saved' = 'draft';
  const list = vi.fn(async (): Promise<readonly PanelInventoryItem[]> => [
    { resourceId: 'art-1', kind: 'artifact', title: 'How an RL environment works', state, claim: null },
  ]);
  await render(props({
    inventory: { list },
    renderViewer: (_entry, context) => (
      <div data-testid="viewer">
        <button type="button" onClick={() => { state = 'saved'; void context.lifecycle.artifact.saveDraft('viewer', 'How an RL environment works'); }}>
          Save artifact
        </button>
      </div>
    ),
  }));
  expect(text()).toContain('Draft');
  await click('How an RL environment worksDraft');
  expect(viewer()).not.toBeNull();
  await click('Save artifact');
  await click('Close viewer');
  expect(viewer()).toBeNull();
  expect(text()).toContain('How an RL environment works');
  expect(text()).not.toContain('Draft');
});

test('a failed file read says so and offers Try again', async () => {
  const list = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(files);
  await render(props({ inventory: { list } }));
  expect(panel()!.querySelector('[role="alert"]')).toBeNull();
  const toasts = [...document.body.querySelectorAll('[data-exec-standalone-toast] [role="alert"]')]
    .map((node) => node.textContent ?? '')
    .join(' ');
  expect(toasts).toContain('could not be loaded');
  await click('Try again');
  expect(text()).toContain('Report');
});

test('opening a file takes the wide viewer, and closing the viewer returns to the sidebar with the tab kept', async () => {
  const list = vi.fn(async () => files);
  await render(props({ inventory: { list } }));
  await click('Report');
  expect(viewer()).not.toBeNull();
  expect(tabs()).toHaveLength(1);
  await click('Close viewer');
  expect(viewer()).toBeNull();
  expect(text()).toContain('Files');
  expect(panel()!.closest('[style]')!.getAttribute('style')).toContain('width: 320px');
  await click('Report');
  expect(tabs()).toHaveLength(1);
  expect(viewer()).not.toBeNull();
});

test('the sidebar floats over the chat edge so the chat scrollbar stays at the far right, and a wide viewer docks beside it', async () => {
  const inset = (): string => h.host.querySelector('[data-testid="right-inset"]')!.textContent ?? '';
  await render(props());
  expect(inset()).toBe('320');
  expect(panel()!.closest('[style]')!.className).toContain('absolute');
  await click('open-1');
  expect(inset()).toBe('0');
  expect(panel()!.closest('[style]')!.className).not.toContain('absolute');
});

test('counts are tokens, not bare numbers', async () => {
  await render(props());
  await click('announce-work');
  const needs = panel()!.querySelector('section[aria-label="Needs you"] h3')!;
  expect(needs.querySelector('span:last-child')!.textContent).toBe('1');
  expect(needs.children).toHaveLength(2);
  expect(needs.lastElementChild!.className).toContain('token');
});

test('a chat that never delegated has no Workers section at all', async () => {
  await render(props());
  expect(panel()!.querySelector('section[aria-label="Workers"]')).toBeNull();
  expect(panel()!.querySelector('section[aria-label="Needs you"]')).toBeNull();
});

test('a sidebar that opened by default is still open the next time the task is opened, with nothing in it yet', async () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  await render(props({ storage, conversationId: 'chat-9' }));
  expect([...saved.values()].join()).toContain('"open":true');
  expect(panel()).not.toBeNull();
  await remount();
  await render(props({ storage, conversationId: 'chat-9' }));
  expect(panel()).not.toBeNull();
  expect(h.presentation).toMatchObject({ sidebar: { open: true } });
  expect(text()).toContain(OVERVIEW_EMPTY);
});

test('work and files fill the open sidebar by themselves as the task goes', async () => {
  const list = vi.fn(async () => [] as PanelInventoryItem[]);
  await render(props({ inventory: { list } }));
  expect(text()).toContain(OVERVIEW_EMPTY);
  await click('announce-work');
  expect(text()).toContain('Pick a venue');
  expect(text()).not.toContain(OVERVIEW_EMPTY);
  const before = list.mock.calls.length;
  await click('state-ready');
  expect(list.mock.calls.length).toBe(before + 1);
});
