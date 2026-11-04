import { act } from 'react';
import { expect, test, vi } from 'vitest';
import type { PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import type { TaskPanelPresentation } from '../screens/TaskPage.js';
import { chatMounts, viewerMounts } from './task-page-resource-state.js';
import { chat, click, h, panel, props, readyWith, render, resize, resolverFor, tab, tabs, textarea, useTaskPageHarness, viewer, Viewer } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

useTaskPageHarness();

test('legacy Tasks keep the existing chat without a resource panel control', async () => {
  await render(props({ purpose: null }));
  expect(chat()).not.toBeNull();
  expect([...h.host.querySelectorAll('button')].some((button) => button.textContent === 'Files')).toBe(false);
});

test('a task opens closed and only an explicit Open reveals the panel', async () => {
  await render(props());
  expect(panel()).toBeNull();
  await click('observe');
  expect(panel()).toBeNull();
  await click('open-1');
  expect(panel()).not.toBeNull();
  expect(viewer()).not.toBeNull();
  expect(h.host.querySelector('[role="dialog"]')).toBeNull();
});

test('resize between docked and replace keeps one viewer and one chat mounted, with the draft intact', async () => {
  const seen: TaskPanelPresentation[] = [];
  await render(props({ onPresentationChange: (p) => seen.push(p) }));
  await click('open-1');
  const area = textarea();
  area.value = 'unsent';
  expect(seen.at(-1)).toEqual({ hideComposer: false, composerRightInset: 744 });
  await resize(800);
  expect(seen.at(-1)).toEqual({ hideComposer: true, composerRightInset: 0 });
  expect(chat().parentElement!.hidden).toBe(true);
  expect(textarea()).toBe(area);
  expect(area.value).toBe('unsent');
  await resize(1300);
  expect(textarea()).toBe(area);
  expect(chatMounts.count).toBe(1);
  expect(viewerMounts.count).toBe(1);
});

test('background result updates are quiet and a repeat Open selects the existing tab', async () => {
  await render(props());
  await click('open-1');
  await click('open-2');
  await click('open-1');
  expect(tabs()).toHaveLength(2);
  await click('Close viewer');
  await click('observe');
  expect(panel()).toBeNull();
  await click('Files2');
  expect(tabs()[0]!.getAttribute('aria-label')).toContain('Report v2');
});

test('another chat\'s open request never reveals this panel', async () => {
  await render(props());
  await click('open-foreign');
  expect(panel()).toBeNull();
});

test('a late reply from a previous account never reaches the new owner', async () => {
  let release!: () => void;
  const slow: PanelResourceResolverPort = { resolve: () => new Promise((resolve) => { release = () => resolve(readyWith(tab)); }) };
  await render(props({ resolver: slow }));
  await click('open-1');
  expect(panel()!.textContent).toContain('Opening');
  await render(props({ resolver: slow, accountId: 'acct-2' }));
  expect(panel()).toBeNull();
  await act(async () => { release(); });
  expect(panel()).toBeNull();
  expect(viewer()).toBeNull();
});

test('an unresolvable resource is shown truthfully, never as a same-name fallback', async () => {
  await render(props({ resolver: resolverFor({ status: 'unavailable' }) }));
  await click('open-1');
  expect(panel()!.textContent).toContain('no longer available');
  expect(viewer()).toBeNull();
});

test('hide keeps the viewer mounted with an explicit not-visible flag, then shows the same instance', async () => {
  const flags: boolean[] = [];
  await render(props({ renderViewer: (_e, ctx) => { flags.push(ctx.visible); return <Viewer />; } }));
  await click('open-1');
  await click('Close viewer');
  expect(panel()).toBeNull();
  expect(viewer()).not.toBeNull();
  expect(flags.at(-1)).toBe(false);
  await click('Files1');
  expect(flags.at(-1)).toBe(true);
  expect(viewerMounts.count).toBe(1);
});
