import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { DraftCloseChoice } from '../../studio/runtime/workspace-discard.js';
import type { PanelLifecycle } from '../model/resource-panel-lifecycle.js';
import { guards, owner } from './task-page-resource-state.js';
import { browserTab, canvasResolver, canvasTab, click, dirtyEditTab, h, panel, props, readyWith, render, resize, resolverFor, tab, tabs, textarea, toggleSidebar, useTaskPageHarness, Viewer } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../../../platform/tauri/browser.js', (importOriginal) => import('./task-page-resource-mocks.js').then((m) => m.tauriBrowserMock(importOriginal)));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

useTaskPageHarness();

const CANVAS_ID = 'personal:canvas:canvas-1';

test('closing a draft Canvas runs its own Save / Keep / Cancel flow and keeps the tab unless it settled', async () => {
  owner.askDraftClose.mockResolvedValue('cancel');
  await render(props({ resolver: canvasResolver }));
  await click('open-canvas');
  await click('Close Layout');
  expect(owner.askDraftClose).toHaveBeenCalledWith(CANVAS_ID);
  expect(tabs()).toHaveLength(1);
  expect(panel()!.textContent).not.toContain('Could not close');
  owner.askDraftClose.mockResolvedValue('save');
  owner.publishNamed.mockResolvedValueOnce('needs-name');
  await click('Close Layout');
  expect(tabs()).toHaveLength(1);
  owner.askDraftClose.mockResolvedValue('keep');
  await click('Close Layout');
  expect(owner.keepDraft).toHaveBeenCalledWith(CANVAS_ID);
  expect(tabs()).toHaveLength(0);
});

test('a draft Canvas is never evicted as clean', async () => {
  // covered at the model level; here the draft tab reports as unsaved in its accessible name
  await render(props({ resolver: canvasResolver }));
  await click('open-canvas');
  expect(tabs()[0]!.getAttribute('aria-label')).toContain('unsaved changes');
});

test('the viewer has one compact row: no Resources or Ask about this chrome, Back to chat only when it replaces the chat', async () => {
  await render(props());
  await click('open-1');
  const text = h.host.textContent ?? '';
  expect(text).not.toContain('Resources');
  expect(text).not.toContain('Ask about this');
  expect(h.host.querySelectorAll('h2')).toHaveLength(0);
  expect(h.host.querySelector('[aria-label="Back to chat"]')).toBeNull();
  const area = textarea();
  area.value = 'unsent draft';
  await resize(800);
  expect(h.host.querySelector('[aria-label="Close viewer"]')).toBeNull();
  await click('Back to chat');
  expect(panel()).toBeNull();
  expect(textarea()).toBe(area);
  expect(area.value).toBe('unsent draft');
});

test('an explicit Open and showing a hidden viewer ask the host to hide both rails; resize, hide and the overview never do', async () => {
  const onViewerOpened = vi.fn();
  await render(props({ onViewerOpened }));
  await click('open-foreign');
  expect(onViewerOpened).not.toHaveBeenCalled();
  await click('open-1');
  expect(onViewerOpened).toHaveBeenCalledTimes(1);
  await resize(800);
  await resize(1300);
  await click('Close viewer');
  expect(onViewerOpened).toHaveBeenCalledTimes(1);
  await click('open-1');
  expect(onViewerOpened).toHaveBeenCalledTimes(2);
  await toggleSidebar();
  await toggleSidebar();
  expect(onViewerOpened).toHaveBeenCalledTimes(3);
  await click('Close viewer');
  await toggleSidebar();
  await toggleSidebar();
  expect(onViewerOpened).toHaveBeenCalledTimes(3);
});

test('leaving the task settles canvases, asks about unsaved text, and allows when clean or after the owner is gone', async () => {
  await render(props({ resolver: resolverFor(readyWith(dirtyEditTab)) }));
  await click('open-1');
  expect(await guards.leave!()).toBe('unsaved');
  owner.settleAll.mockResolvedValueOnce(false);
  expect(await guards.leave!()).toBe('unsaved');
  await render(props({ accountId: 'acct-clean' }));
  await click('open-2');
  expect(await guards.leave!()).toBe('allow');
  const late = guards.leave!;
  await act(async () => h.root.unmount());
  expect(await late()).toBe('allow');
  h.root = createRoot(h.host);
});

test('Canvas pop-out and Return reach the panel-owned lifecycle for the captured tab', async () => {
  let lifecycle: PanelLifecycle | undefined;
  await render(props({ resolver: canvasResolver, renderViewer: (_e, ctx) => { lifecycle = ctx.lifecycle; return <Viewer />; } }));
  await click('open-canvas');
  lifecycle!.canvas.popOut(CANVAS_ID);
  lifecycle!.canvas.returnHere(CANVAS_ID);
  expect(guards.popOut).toHaveBeenCalledWith(CANVAS_ID);
  expect(guards.returnTab).toHaveBeenCalledWith(CANVAS_ID);
});

test('only one close question runs at a time and the other tab is never settled by it', async () => {
  let release!: (value: DraftCloseChoice) => void;
  owner.askDraftClose.mockImplementationOnce(() => new Promise<DraftCloseChoice>((resolve) => { release = resolve; }));
  await render(props({ resolver: canvasResolver }));
  await click('open-canvas');
  await click('open-1');
  await click('Close Layout');
  await click('Close Report');
  expect(tabs()).toHaveLength(2);
  await act(async () => release('keep'));
  expect(tabs()).toHaveLength(1);
});

test('a view-only draft Canvas closes cleanly with no Save / Keep / Discard question and is not unsaved work', async () => {
  owner.askDraftClose.mockClear(); owner.keepDraft.mockClear(); owner.discardDraft.mockClear(); owner.closeTab.mockClear();
  await render(props({ resolver: resolverFor(readyWith({ ...canvasTab, readOnly: true })) }));
  await click('open-canvas');
  expect(tabs()[0]!.getAttribute('aria-label')).not.toContain('unsaved');
  await click('Close Layout');
  expect(owner.askDraftClose).not.toHaveBeenCalled();
  expect(owner.closeTab).toHaveBeenCalledWith(CANVAS_ID);
  expect(owner.discardDraft).not.toHaveBeenCalled();
  expect(tabs()).toHaveLength(0);
});

test('an off-screen Task browser tab detaches from the strip, marks itself detached, and takes back its new address on return', async () => {
  let activeTab: unknown;
  await render(props({
    resolver: { resolve: async ({ ref }) => readyWith(ref.kind === 'browser' ? browserTab : tab) },
    renderViewer: (entry) => { activeTab = entry.tab; return <Viewer />; },
  }));
  await click('open-browser');
  await click('open-1');
  await click('Detach Docs');
  expect(guards.browserDetach).toHaveBeenCalledWith('browser-b1', 'https://docs.test');
  await act(async () => guards.browserWindowChange?.('browser-b1', true));
  expect(h.host.querySelector('[aria-label="Detach Docs"]')).toBeNull();
  await click('Docs');
  expect(activeTab).toMatchObject({ kind: 'browser', detached: true, url: 'https://docs.test' });
  await act(async () => guards.browserWindowChange?.('browser-b1', false, { url: 'https://returned.test', title: 'Returned' }));
  expect(activeTab).toMatchObject({ kind: 'browser', detached: false, url: 'https://returned.test', title: 'Returned' });
});
