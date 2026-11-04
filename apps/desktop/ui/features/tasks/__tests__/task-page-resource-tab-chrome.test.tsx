import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WorkspaceTabItem } from '../../workspace/public.js';
import { click, h, props, render, tabs, useTaskPageHarness } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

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
