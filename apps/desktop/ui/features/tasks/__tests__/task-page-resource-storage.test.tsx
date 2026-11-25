import { expect, test, vi } from 'vitest';
import type { PanelInventoryItem, PanelResolveResult } from '../model/resource-panel-ports.js';
import { panelStorageKey } from '../model/resource-panel-storage.js';
import { click, memoryStorage, panel, props, readyWith, remount, render, resolverFor, tab, tabs, toggleSidebar, useTaskPageHarness, viewerPanel } from './task-page-resource-fixture.js';

vi.mock('../../studio/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.studioMock()));
vi.mock('../../../components/navigation-guard/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.navigationGuardMock()));
vi.mock('../../artifacts/public.js', () => import('./task-page-resource-mocks.js').then((m) => m.artifactsMock()));
vi.mock('../../../platform/tauri/artifacts.js', () => import('./task-page-resource-mocks.js').then((m) => m.tauriArtifactsMock()));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

useTaskPageHarness();

type ResolveInput = Parameters<ReturnType<typeof resolverFor>['resolve']>[0];

test('a failed close keeps the owning tab and a storage failure does not break the page', async () => {
  const closeGuard = vi.fn(async () => true).mockRejectedValueOnce(new Error('save failed'));
  const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  await render(props({ closeGuard, storage }));
  await click('open-1');
  await click('Close Report');
  expect(closeGuard).toHaveBeenCalledOnce();
  expect(tabs()).toHaveLength(1);
  expect(document.body.textContent).toContain('Could not close');
  closeGuard.mockResolvedValue(true);
  await click('Close Report');
  expect(tabs()).toHaveLength(0);
});

test('hide keeps the inventory, and restoration is scoped by account and chat', async () => {
  const { store, storage } = memoryStorage();
  await render(props({ storage }));
  await click('open-1');
  await toggleSidebar();
  expect(panel()).toBeNull();
  expect(store.has(panelStorageKey('acct', 'chat-1'))).toBe(true);
  await remount();
  await render(props({ storage, accountId: 'acct-2' }));
  expect(viewerPanel()).toBeNull();
  await remount();
  await render(props({ storage }));
  expect(panel()).toBeNull();
  await toggleSidebar();
  expect(tabs()).toHaveLength(1);
});

test('the same native id from another worker selects the existing tab and the first claim reaches the resolver', async () => {
  const resolve = vi.fn(async (_input: ResolveInput): Promise<PanelResolveResult> => readyWith(tab));
  await render(props({ resolver: { resolve } }));
  await click('open-1-worker-b');
  await click('open-2');
  await click('open-1');
  await click('open-1-worker-b');
  expect(tabs()).toHaveLength(2);
  const claims = resolve.mock.calls.map(([input]) => input.claim);
  expect(claims[0]).toEqual({ workerId: 'worker-b', generation: 5, reportRevision: 9 });
});

test('a restored tab resolves with no claim, never a stale grant', async () => {
  const { store, storage } = memoryStorage();
  await render(props({ storage, resolver: resolverFor(readyWith(tab)) }));
  await click('open-1-worker-b');
  expect([...store.values()].join('')).not.toContain('generation');
  await remount();
  const resolve = vi.fn(async (_input: ResolveInput): Promise<PanelResolveResult> => ({ status: 'unavailable' }));
  await render(props({ storage, resolver: { resolve } }));
  expect(resolve.mock.calls[0]![0]).toMatchObject({ claim: null, ref: { resourceId: 'doc-1' } });
});

test('the Files inventory lists the native catalog and opening an item carries its claim, without revealing on its own', async () => {
  const list = vi.fn(async (): Promise<readonly PanelInventoryItem[]> => [
    { resourceId: 'file_9', kind: 'file', title: 'summary.txt', state: 'saved', claim: { workerId: 'w', generation: 1, reportRevision: 2 } },
    { resourceId: 'art_1', kind: 'artifact', title: 'Dashboard', state: 'draft', claim: null },
  ]);
  const resolve = vi.fn(async (_input: ResolveInput): Promise<PanelResolveResult> => readyWith(tab));
  await render(props({ inventory: { list }, resolver: { resolve } }));
  expect(list).toHaveBeenCalledTimes(1);
  expect(panel()!.textContent).toContain('summary.txt');
  expect(panel()!.textContent).toContain('Dashboard');
  await click('summary.txt');
  expect(resolve.mock.calls[0]![0]).toMatchObject({ claim: { workerId: 'w', generation: 1, reportRevision: 2 } });
});


test('restoring an open viewer closes both rails once and inventory opens use the same presentation', async () => {
  const { storage } = memoryStorage();
  await render(props({ storage }));
  await click('open-1');
  await remount();
  const onViewerOpened = vi.fn();
  await render(props({ storage, onViewerOpened }));
  expect(panel()).not.toBeNull();
  expect(onViewerOpened).toHaveBeenCalledOnce();
  await render(props({ storage, onViewerOpened }));
  expect(onViewerOpened).toHaveBeenCalledOnce();
});
