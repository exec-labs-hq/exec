import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { StudioAccountContext } from '../runtime/account-context.js';
import { useCanvasPopoutHost } from '../runtime/useCanvasPopoutHost.js';

const native = vi.hoisted(() => ({ open: vi.fn(), requestReturn: vi.fn(), handlers: new Map<string, (payload: any) => void>() }));
const owner = vi.hoisted(() => ({ closeTab: vi.fn() }));
vi.mock('../../../platform/tauri/studio/popout.js', () => ({
  studioPopoutOpen: native.open, studioPopoutRequestReturn: native.requestReturn,
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: unknown) => void) => {
    native.handlers.set(name, handler);
    return () => native.handlers.delete(name);
  }),
}));
vi.mock('../runtime/workspace-context.js', () => ({ useStudioWorkspace: () => owner }));

const canvas = newCanvasTab({ projectId: 'cp_1', slug: 'hero', threadId: 'thread', title: 'Hero', draft: true });
const editor = newCanvasTab({ projectId: 'cp_2', slug: 'film', threadId: 'thread', title: 'Film', surface: 'editor' });
const onError = vi.fn();
const setRouteDirect = vi.fn();
let host: HTMLDivElement;
let root: Root;
let state: WorkspaceTabsState;
let api: ReturnType<typeof useCanvasPopoutHost>;
const ref = { current: { tabs: [canvas, editor], activeId: canvas.id } as WorkspaceTabsState };

function Harness() {
  const [tabs, setTabs] = useState<WorkspaceTabsState>(ref.current);
  state = tabs;
  ref.current = tabs;
  api = useCanvasPopoutHost({ setWorkspaceTabs: setTabs, workspaceTabsRef: ref, setRouteDirect, onError });
  return null;
}
const detached = () => (state.tabs[0] as { detached?: boolean }).detached;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  native.handlers.clear();
  ref.current = { tabs: [canvas, editor], activeId: canvas.id };
  owner.closeTab.mockResolvedValue(true);
  native.open.mockResolvedValue(undefined);
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<StudioAccountContext.Provider value="user_1"><Harness /></StudioAccountContext.Provider>));
});
afterEach(async () => act(async () => root.unmount()));

test('popping out closes this window\'s session before the new window opens, and marks the tab detached', async () => {
  await act(async () => api.popOutCanvasTab(canvas.id));
  expect(detached()).toBe(true);
  expect(owner.closeTab).toHaveBeenCalledWith(canvas.id);
  expect(native.open).toHaveBeenCalledWith(canvas.id, expect.stringContaining('"accountKey":"user_1"'));
  expect(owner.closeTab.mock.invocationCallOrder[0]).toBeLessThan(native.open.mock.invocationCallOrder[0]!);
});

test('a session that will not close never opens a window and leaves the canvas in place', async () => {
  owner.closeTab.mockResolvedValue(false);
  await act(async () => api.popOutCanvasTab(canvas.id));
  expect(native.open).not.toHaveBeenCalled();
  expect(detached()).toBeUndefined();
  expect(onError).toHaveBeenCalledTimes(1);
});

test('a window that fails to open gives the canvas back to this pane', async () => {
  native.open.mockRejectedValue(new Error('no window'));
  await act(async () => api.popOutCanvasTab(canvas.id));
  expect(detached()).toBeUndefined();
  expect(onError).toHaveBeenCalledTimes(1);
});

test('returning clears the mark, and the window\'s renames and saves reach the tab', async () => {
  await act(async () => api.popOutCanvasTab(canvas.id));
  await act(async () => native.handlers.get('studio://popout-tab-change')!({ tabId: canvas.id, title: 'Renamed', slug: 'saved', draft: false }));
  expect(state.tabs[0]).toMatchObject({ title: 'Renamed', slug: 'saved' });
  expect((state.tabs[0] as { draft?: boolean }).draft).toBeFalsy();
  await act(async () => native.handlers.get('studio://popout-returned')!({ tabId: canvas.id }));
  expect(detached()).toBeUndefined();
  expect(setRouteDirect).toHaveBeenCalledWith('live');
});

test('a second pop out while the first is moving is ignored', async () => {
  await act(async () => { void api.popOutCanvasTab(canvas.id); await api.popOutCanvasTab(canvas.id); });
  expect(native.open).toHaveBeenCalledTimes(1);
});

test('a canvas this host does not own never navigates or changes its tabs', async () => {
  await act(async () => native.handlers.get('studio://popout-returned')!({ tabId: 'another-hosts-canvas' }));
  await act(async () => native.handlers.get('studio://popout-tab-change')!({ tabId: 'another-hosts-canvas', title: 'Nope' }));
  expect(setRouteDirect).not.toHaveBeenCalled();
  expect(state.tabs[0]).toMatchObject({ title: 'Hero' });
});

test('a direct pop-out request keeps the video editor and its session in the console', async () => {
  await act(async () => api.popOutCanvasTab(editor.id));
  expect(owner.closeTab).not.toHaveBeenCalled();
  expect(native.open).not.toHaveBeenCalled();
  expect(state.tabs[1]).toEqual(editor);
});
