import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { PanelCloseGuard, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import { MAX_RESOURCE_TABS } from '../model/resource-panel-types.js';
import { useTaskResourcePanel, type TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';
import { openRequest } from './task-page-resource-mocks.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const doc = (id: string, dirty = false): WorkspaceTab => ({
  id: `t-${id}`, kind: 'edit', title: id, path: `p-${id}`, content: dirty ? 'a' : 'b', savedContent: 'b', language: 'plaintext',
  dirty, readOnly: false, metadata: null, error: null, hasErrors: false,
});
const draft = (id: string): WorkspaceTab => ({ id: `t-${id}`, kind: 'artifact', title: id, artifactId: id, slug: id, threadId: 't', draft: true, versionId: null });

let api: TaskResourcePanelController;
let root: Root;
let host: HTMLDivElement;
function Harness({ resolver, closeGuard }: { resolver: PanelResourceResolverPort; closeGuard?: PanelCloseGuard }): null {
  api = useTaskResourcePanel({ accountId: 'a', conversationId: 'chat', storage: null, resolver, closeGuard });
  return null;
}
beforeEach(() => { host = document.createElement('div'); root = createRoot(host); });
afterEach(() => act(() => root.unmount()));
const mount = (resolver: PanelResourceResolverPort, closeGuard?: PanelCloseGuard) => act(async () => root.render(<Harness resolver={resolver} closeGuard={closeGuard} />));
const open = (id: string) => act(async () => api.openResource(openRequest('chat', id, id)));
const ids = () => api.state.entries.map((entry) => entry.resourceId);

test('Cancel keeps the tab quietly; a failed close records an error and retry clears it', async () => {
  const guard = vi.fn<PanelCloseGuard>().mockResolvedValue(false);
  await mount({ resolve: async ({ ref }) => ({ status: 'ready', tab: doc(ref.resourceId) }) }, guard);
  await open('report');
  const key = api.state.activeKey!;
  await act(async () => { expect(await api.closeResource(key)).toBe(false); });
  expect(ids()).toEqual(['report']);
  expect(api.closeFailure).toBeNull();
  guard.mockRejectedValueOnce(new Error('save failed'));
  await act(async () => { expect(await api.closeResource(key)).toBe(false); });
  expect(ids()).toEqual(['report']);
  expect(api.closeFailure).toBe(key);
  guard.mockResolvedValue(true);
  await act(async () => { expect(await api.closeResource(key)).toBe(true); });
  expect(ids()).toEqual([]);
  expect(api.closeFailure).toBeNull();
});

test('an admission still in flight when its tab is evicted is released exactly once and never selected', async () => {
  const release = vi.fn();
  let finish!: () => void;
  const slowTab = doc('slow');
  const resolver: PanelResourceResolverPort = {
    release,
    resolve: ({ ref }) => ref.resourceId === 'slow'
      ? new Promise((resolve) => { finish = () => resolve({ status: 'ready', tab: slowTab }); })
      : Promise.resolve({ status: 'ready', tab: doc(ref.resourceId) }),
  };
  await mount(resolver);
  await open('slow');
  for (let i = 1; i < MAX_RESOURCE_TABS; i += 1) await open(`r${i}`);
  expect(ids()).toHaveLength(MAX_RESOURCE_TABS);
  await open('r-extra'); // the 31st: the oldest clean, inactive tab (slow) makes room
  expect(ids()).not.toContain('slow');
  const active = api.state.activeKey;
  await act(async () => finish());
  expect(release).toHaveBeenCalledExactlyOnceWith(slowTab);
  expect(ids()).not.toContain('slow');
  expect(api.state.activeKey).toBe(active);
});

test('a duplicated draft joins at 30 tabs by evicting a clean old tab, as an explicit open would', async () => {
  const resolver: PanelResourceResolverPort = { resolve: async ({ ref }) => ({ status: 'ready', tab: doc(ref.resourceId) }) };
  await mount(resolver);
  for (let i = 0; i < MAX_RESOURCE_TABS; i += 1) await open(`r${i}`);
  act(() => api.adoptTab(draft('copy'), 'artifact', 'copy'));
  expect(ids()).toContain('copy');
  expect(ids()).not.toContain('r0');
  expect(ids()).toHaveLength(MAX_RESOURCE_TABS);
  expect(api.state.entries.find((entry) => entry.resourceId === 'copy')?.status).toBe('ready');
});

test('with every tab holding unsaved work the duplicate is not shown, nothing is evicted, and the panel says why', async () => {
  const resolver: PanelResourceResolverPort = { resolve: async ({ ref }) => ({ status: 'ready', tab: doc(ref.resourceId, true) }) };
  await mount(resolver);
  for (let i = 0; i < MAX_RESOURCE_TABS; i += 1) await open(`r${i}`);
  const before = ids();
  act(() => api.adoptTab(draft('copy'), 'artifact', 'copy'));
  expect(ids()).toEqual(before);
  expect(api.state.notice).toBe('limit');
});
