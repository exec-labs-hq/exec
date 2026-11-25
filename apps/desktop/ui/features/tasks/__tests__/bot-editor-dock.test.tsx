import { expect, test, vi } from 'vitest';
import { WorkspaceComposerDock } from '../../workspace/public.js';
import type { TaskPageProps } from '../screens/TaskPage.js';
import { chatMounts, owner } from './task-page-resource-state.js';
import { canvasTab, chat, click, h, panel, props, readyWith, render, resize, tab, useTaskPageHarness, viewer, viewerPanel, Viewer } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

useTaskPageHarness();

function videoProps(extra: Partial<TaskPageProps> = {}): TaskPageProps {
  const dockRef = { current: null };
  return props({
    canvasScope: { threadId: 't', writable: true },
    resolver: { resolve: async ({ ref }) => readyWith(ref.kind === 'canvas' ? { ...canvasTab, draft: false, surface: 'editor' } : tab) },
    botSummary: { title: 'Research', appearance: { preset: 'coral', isDefault: false } },
    renderViewer: () => <Viewer />,
    renderComposer: (panel, taskTranscript) => <WorkspaceComposerDock
      active dockRef={dockRef} dockInsets={{ left: 0, right: 0 }}
      taskOrNoThread hasDocument={false} presentation={panel ? { hidden: panel.hideComposer, rightInset: panel.composerRightInset } : undefined}
      editorChat={panel?.editor ? { projectId: panel.editor.projectId, title: panel.editor.title, bot: panel.editor.bot } : undefined}
      taskTranscript={taskTranscript}
      renderTaskSurface={() => <textarea aria-label="Bot message" />}
      renderDocumentSurface={() => null} renderConversationSurface={() => null}
    />,
    ...extra,
  });
}

test('a bot editor takes the workspace and keeps its transcript and composer when returning to the bot', async () => {
  await render(videoProps());
  await click('open-1');
  const originalChat = chat();
  const composer = h.host.querySelector<HTMLTextAreaElement>('[aria-label="Bot message"]')!;
  await click('open-canvas');
  const dialog = h.host.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('h2')?.textContent).toBe('Research');
  expect(dialog.querySelector('h2')?.getAttribute('aria-label')).toBe('Sending this message to Research');
  expect(dialog.contains(originalChat)).toBe(true);
  expect(h.host.querySelector('[aria-label="Bot viewer"]')?.getAttribute('data-mode')).toBe('replace');
  await resize(800);
  expect(dialog.hasAttribute('hidden')).toBe(false);

  await click('Dismiss editor chat');
  expect(h.host.querySelector('[aria-label="Open editor chat"] .bot-avatar')?.getAttribute('data-preset')).toBe('coral');
  await click('Open editor chat');
  composer.value = 'Keep this draft';
  await click('Back to bot');

  expect(viewer()).toBeNull();
  expect(h.host.querySelector('[role="dialog"]')).toBeNull();
  expect(chat()).toBe(originalChat);
  expect(chatMounts.count).toBe(1);
  expect(h.host.querySelector('[aria-label="Bot message"]')).toBe(composer);
  expect(composer.value).toBe('Keep this draft');
  expect(panel()?.getAttribute('data-mode')).toBe('docked');
  expect(h.presentation?.sidebar?.open).toBe(true);
  await click('open-1');
  expect(viewer()).not.toBeNull();
});

test.each([
  { width: 1200, sidebarOpen: true },
  { width: 650, sidebarOpen: false },
])('Back to chat restores the bot conversation and fits the overview at $width px', async ({ width, sidebarOpen }) => {
  await render(videoProps());
  await click('open-canvas');
  await resize(width);
  const originalChat = chat();
  await click('Back to chat');

  expect(chat()).toBe(originalChat);
  expect(chat().closest('[hidden]')).toBeNull();
  expect(viewerPanel()).toBeNull();
  expect(h.presentation?.sidebar?.open).toBe(sidebarOpen);
  expect(panel()?.getAttribute('data-mode') ?? null).toBe(sidebarOpen ? 'docked' : null);
});

test('Back to bot preserves an unsaved Bot Editor draft and asks the host to restore the bot rail', async () => {
  const onReturnToBot = vi.fn();
  await render(videoProps({
    onReturnToBot,
    resolver: { resolve: async () => readyWith({ ...canvasTab, title: 'Promo Draft', draft: true, surface: 'editor' }) },
  }));
  await click('open-canvas');
  expect(viewer()).not.toBeNull();

  await click('Back to bot');
  expect(owner.askDraftClose).not.toHaveBeenCalled();
  expect(owner.discardDraft).not.toHaveBeenCalled();
  expect(owner.closeTab).not.toHaveBeenCalled();
  expect(onReturnToBot).toHaveBeenCalledTimes(1);
  expect(viewer()).toBeNull();
  expect(h.host.querySelector('[role="dialog"]')).toBeNull();

  await click('open-canvas');
  expect(viewer()).not.toBeNull();
});

test('explicitly closing a draft Bot Editor tab still runs the close guard', async () => {
  owner.askDraftClose.mockResolvedValueOnce('cancel');
  await render(videoProps({
    resolver: { resolve: async () => readyWith({ ...canvasTab, draft: true, surface: 'editor' }) },
  }));
  await click('open-canvas');
  await click('Close Layout');
  expect(owner.askDraftClose).toHaveBeenCalledWith(canvasTab.id);
  expect(viewer()).not.toBeNull();
});
