import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WorkspaceTabItem } from '../../workspace/public.js';
import * as tauriWindow from '../../../platform/tauri/window.js';
import { click, h, panel, props, render, tabs, toggleSidebar, useTaskPageHarness } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

const canvasNative = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../../platform/tauri/studio/projects.js', async (load) => ({
  ...await load<Record<string, unknown>>(), studioProjectCreate: canvasNative.create,
}));

useTaskPageHarness();

const closeButton = (root: ParentNode, title: string): HTMLButtonElement => root.querySelector(`button[aria-label="Close ${title}"]`)!;

test('a Task tab and its close control are the shared workspace tab primitive, not a copy', async () => {
  await render(props());
  await click('open-1');
  const taskItem = tabs()[0]!.parentElement!;
  const taskClose = closeButton(h.host, 'Report');

  const probe = document.createElement('div');
  document.body.append(probe);
  const probeRoot = createRoot(probe);
  await act(async () => {
    probeRoot.render(<WorkspaceTabItem title="Report" active ariaLabel="Report" icon={null} onActivate={() => undefined} onClose={() => undefined} />);
  });
  const projectItem = probe.querySelector('[data-active]')!;
  expect(taskItem.className).toBe(projectItem.className);
  expect(taskClose.className).toBe(closeButton(probe, 'Report').className);
  expect(taskClose.className).toContain('h-6 w-6');
  expect(taskItem.querySelector('span.bg-foreground.h-px')).not.toBeNull();
  expect(projectItem.querySelector('span.bg-foreground.h-px')).not.toBeNull();
  await act(async () => probeRoot.unmount());
  probe.remove();
});

test('the Task tab keeps its full accessible name and arrow keys move between tabs', async () => {
  await render(props());
  await click('open-1');
  await click('open-2');
  expect(tabs()).toHaveLength(2);
  expect(tabs()[0]!.getAttribute('aria-label')).toContain('Report');
  const first = tabs()[0] as HTMLElement;
  await act(async () => { first.focus(); first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
  expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(tabs()[1]);
});

test('Bot overview groups Talk, Edit and New resource in the full-width header above Files', async () => {
  const onTalk = vi.fn();
  await render(props({
    canvasScope: { threadId: 'bot-scope', writable: true },
    botIdentity: {
      accountId: 'acct',
      identity: { conversationId: 'chat-1', title: 'Research', appearance: { preset: 'coral', isDefault: false } },
      port: { get: vi.fn(), update: vi.fn() },
      onSaved: vi.fn(),
    },
    onTalk,
    inventory: { list: async () => [{ resourceId: 'doc-1', kind: 'file', title: 'Report', state: 'saved', claim: null }] },
  }));
  const header = h.host.querySelector('header')!;
  const labels = () => [...header.querySelectorAll('button')].map(button => button.getAttribute('aria-label'));
  expect(labels()).toEqual(['Talk to Research', 'Edit Research', 'New resource', 'Toggle bot sidebar']);
  expect(header.classList.contains('border-b')).toBe(true);
  expect(header.parentElement?.style.marginRight).toBe('');
  expect(panel()!.textContent).toContain('Files');
  expect(panel()!.querySelector('[aria-label="New resource"]')).toBeNull();

  await toggleSidebar();
  expect(panel()).toBeNull();
  expect(labels()).toContain('New resource');
  await click('Talk to Research');
  expect(onTalk).toHaveBeenCalledOnce();
});

test('the narrow Files overview keeps one New resource action next to Back to chat', async () => {
  h.width = 600;
  await render(props({ canvasScope: { threadId: 'bot-scope', writable: true } }));
  const visibleCreates = () => [...h.host.querySelectorAll('[aria-label="New resource"]')].filter(button => !button.closest('[hidden]'));
  expect(visibleCreates()).toHaveLength(1);
  expect(visibleCreates()[0]?.closest('header')).not.toBeNull();
  await toggleSidebar();
  expect(visibleCreates()).toHaveLength(1);
  expect(panel()!.querySelector('[aria-label="New resource"]')).toBe(visibleCreates()[0]);
  expect(panel()!.querySelector('[aria-label="Back to chat"]')).not.toBeNull();
});

test('New canvas opens a native draft from the empty Bot resource panel', async () => {
  canvasNative.create.mockResolvedValueOnce({
    projectId: 'cp_new', slug: 'untitled-canvas', draft: true,
  });
  await render(props({ canvasScope: { threadId: 'bot-scope', writable: true } }));
  await click('New resource');
  await act(async () => {
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === 'New canvas')!.click();
  });
  expect(canvasNative.create).toHaveBeenLastCalledWith({
    thread_id: 'bot-scope', title: 'Untitled canvas', draft: true,
  });
  expect(tabs()[0]?.getAttribute('aria-label')).toBe('Canvas: Untitled canvas, unsaved changes');
  expect(h.presentation?.canvas).toEqual({
    accountId: 'acct', conversationId: 'chat-1', projectId: 'cp_new', title: 'Untitled canvas', draft: true,
  });
  expect(h.host.querySelector('button[aria-label="New resource"]')).not.toBeNull();
});

test('a late Canvas create never opens its draft in another Bot', async () => {
  let finish!: (result: unknown) => void;
  canvasNative.create.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render(props({ canvasScope: { threadId: 'first', writable: true } }));
  await click('New resource');
  await act(async () => {
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === 'New canvas')!.click();
  });
  await render(props({ conversationId: 'other', canvasScope: { threadId: 'second', writable: false } }));
  await act(async () => finish({ projectId: 'cp_late', slug: 'late', draft: true }));
  expect(tabs()).toHaveLength(0);
  expect(h.host.querySelector('button[aria-label="New resource"]')).toBeNull();
});

test('New editor opens an Editor draft within the current Bot scope', async () => {
  canvasNative.create.mockResolvedValueOnce({ projectId: 'cp_new_video', slug: 'untitled-video', draft: true });
  await render(props({ canvasScope: { threadId: 'bot-scope', writable: true } }));
  await click('New resource');
  await act(async () => {
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === 'New editor')!.click();
  });
  expect(canvasNative.create).toHaveBeenLastCalledWith({ thread_id: 'bot-scope', title: 'Untitled video', draft: true, editor: true });
  expect(tabs()[0]?.getAttribute('aria-label')).toBe('Video: Untitled video, unsaved changes');
  expect(h.host.querySelector('button[aria-label="Detach Untitled video"]')).toBeNull();
});

test('PersonalBotHeader drags and double-click maximizes the window on background whitespace, ignoring action buttons', async () => {
  const dragSpy = vi.spyOn(tauriWindow, 'startWindowDragging').mockResolvedValue(undefined);
  const maxSpy = vi.spyOn(tauriWindow, 'toggleWindowMaximize').mockResolvedValue(undefined);

  await render(props({
    canvasScope: { threadId: 'bot-scope', writable: true },
    botIdentity: {
      accountId: 'acct',
      identity: { conversationId: 'chat-1', title: 'Research', appearance: { preset: 'coral', isDefault: false } },
      port: { get: vi.fn(), update: vi.fn() },
      onSaved: vi.fn(),
    },
  }));

  const header = h.host.querySelector('header[aria-label="Bot header"]')!;
  header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
  expect(dragSpy).toHaveBeenCalledTimes(1);

  header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));
  expect(maxSpy).toHaveBeenCalledTimes(1);

  dragSpy.mockClear();
  maxSpy.mockClear();

  const editBtn = header.querySelector('button[aria-label="Edit Research"]')!;
  editBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
  editBtn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));
  expect(dragSpy).not.toHaveBeenCalled();
  expect(maxSpy).not.toHaveBeenCalled();
});

test('opening a non-editor viewer in docked mode moves Toggle bot sidebar out of PersonalBotHeader to the window title bar', async () => {
  await render(props({
    canvasScope: { threadId: 'bot-scope', writable: true },
    botIdentity: {
      accountId: 'acct',
      identity: { conversationId: 'chat-1', title: 'Research', appearance: { preset: 'coral', isDefault: false } },
      port: { get: vi.fn(), update: vi.fn() },
      onSaved: vi.fn(),
    },
  }));
  expect(h.presentation?.sidebar?.inHeader).toBe(true);
  expect(h.host.querySelector('header[aria-label="Bot header"] button[aria-label="Toggle bot sidebar"]')).not.toBeNull();

  await click('open-1');
  expect(panel()?.getAttribute('data-mode')).toBe('docked');
  expect(h.presentation?.sidebar?.inHeader).toBe(false);
  expect(h.host.querySelector('header[aria-label="Bot header"] button[aria-label="Toggle bot sidebar"]')).toBeNull();

  // Closing the viewer returns to overview and restores the toggle in PersonalBotHeader
  await click('Close viewer');
  expect(h.presentation?.sidebar?.inHeader).toBe(true);
  expect(h.host.querySelector('header[aria-label="Bot header"] button[aria-label="Toggle bot sidebar"]')).not.toBeNull();
});

test('Group F toggle ownership matrix across overview, docked/replace viewer, editor, no-header, and mount sync', async () => {
  const identity = {
    accountId: 'acct',
    identity: { conversationId: 'chat-1', title: 'Research', appearance: { preset: 'coral' as const, isDefault: false } },
    port: { get: vi.fn(), update: vi.fn() },
    onSaved: vi.fn(),
  };
  const headerToggleBtn = () => h.host.querySelector('header[aria-label="Bot header"] button[aria-label="Toggle bot sidebar"]');

  // 1. Overview (wide 1200px) with header -> inHeader: true, PersonalBotHeader owns toggle
  await render(props({ canvasScope: { threadId: 'bot-scope', writable: true }, botIdentity: identity }));
  expect(h.presentation?.sidebar?.inHeader).toBe(true);
  expect(headerToggleBtn()).not.toBeNull();

  // 2. Collapsed bot sidebar in overview -> inHeader remains true, PersonalBotHeader still owns toggle
  await toggleSidebar();
  expect(h.presentation?.sidebar?.open).toBe(false);
  expect(h.presentation?.sidebar?.inHeader).toBe(true);
  expect(headerToggleBtn()).not.toBeNull();
  await toggleSidebar();

  // 3. Viewer docked (1200px) -> inHeader: false, ConsoleTitleBar owns toggle
  await click('open-1');
  expect(panel()?.getAttribute('data-mode')).toBe('docked');
  expect(h.presentation?.sidebar?.inHeader).toBe(false);
  expect(headerToggleBtn()).toBeNull();

  // 4. Viewer replace (narrow 600px) -> inHeader: false, chat header hidden, ConsoleTitleBar owns toggle
  h.width = 600;
  await act(async () => { h.observer?.(); });
  expect(panel()?.getAttribute('data-mode')).toBe('replace');
  expect(h.presentation?.sidebar?.inHeader).toBe(false);
  expect(h.presentation?.hideComposer).toBe(true);

  // 5. Editor surface -> inHeader: false, PersonalBotHeader unmounted, ConsoleTitleBar owns toggle
  h.width = 1200;
  await act(async () => { h.observer?.(); });
  canvasNative.create.mockResolvedValueOnce({ projectId: 'cp_vid', slug: 'vid', draft: true });
  await click('New resource');
  await act(async () => {
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === 'New editor')!.click();
  });
  expect(h.presentation?.sidebar?.inHeader).toBe(false);
  expect(h.host.querySelector('header[aria-label="Bot header"]')).toBeNull();

  // 6. No header (no botIdentity and non-writable canvasScope) -> inHeader: false, ConsoleTitleBar owns toggle
  await render(props({ conversationId: 'chat-no-header', botIdentity: null, canvasScope: undefined }));
  expect(h.presentation?.sidebar?.inHeader).toBe(false);
  expect(h.host.querySelector('header[aria-label="Bot header"]')).toBeNull();
});
