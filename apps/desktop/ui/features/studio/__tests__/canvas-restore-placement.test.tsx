import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { selectWorkspaceLayout, type WorkspaceSplit } from '../../workspace/tabs/model/selectWorkspaceLayout.js';
import { useCanvasTabCommands } from '../runtime/useCanvasTabCommands.js';

const native = vi.hoisted(() => ({ create: vi.fn(), list: vi.fn() }));
const owner = vi.hoisted(() => ({
  lifetimeKey: 'account/thread', registerRetirement: () => () => {},
  refusal: () => null,
  renameTab: vi.fn(), closeTab: vi.fn(), settleForThreads: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectCreate: native.create, studioProjectList: native.list,
}));
vi.mock('../runtime/workspace-context.js', () => ({ useStudioWorkspace: () => owner }));

const canvas = { ...newCanvasTab({ projectId: 'cp_saved', slug: 'saved',
  threadId: 'thread', title: 'Saved Canvas', pageId: 'page-2' }), pinned: true };
const chat = { id: 'chat', kind: 'chat' as const, title: 'Existing chat', threadId: 'thread',
  sessionId: null, harnessId: null, selectedModelId: null };
const pin = vi.fn();
const rails = vi.fn();
let initial: WorkspaceTabsState;
let state: WorkspaceTabsState;
let split: WorkspaceSplit | null;
let manualSplit: (value: WorkspaceSplit) => void;
let root: Root;
let host: HTMLDivElement;

function Harness({ threadId = 'thread' }: { threadId?: string }) {
  const [tabs, setTabs] = useState(initial);
  const [placement, setPlacement] = useState<WorkspaceSplit | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  state = tabs; split = placement; manualSplit = setPlacement;
  useCanvasTabCommands({ activeThreadId: threadId, workspaceTabsRef: tabsRef,
    setWorkspaceTabs: setTabs, setWorkspaceSplit: setPlacement,
    setWorkspaceRailVisibility: rails, setRouteDirect: vi.fn(),
    pinCanvas: pin, releaseCanvasPin: vi.fn(), onError: vi.fn() });
  return null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  initial = { tabs: [chat, canvas], activeId: canvas.id };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('restored selected Canvas opens on the right and preserves its durable identity without native work', async () => {
  await act(async () => root.render(<Harness />));
  expect(split).toEqual({ tabId: canvas.id, side: 'right', group: 'canvas' });
  const layout = selectWorkspaceLayout(state, split);
  expect(layout.primaryWorkspaceTab).toEqual(chat);
  expect(layout.splitWorkspaceTab).toEqual(canvas);
  expect(layout.workspaceSplitDefaultRatio).toBe(0.38);
  expect(state.tabs).toEqual([chat, canvas]);
  expect(pin).toHaveBeenCalledExactlyOnceWith(canvas.id);
  expect(rails).toHaveBeenCalledExactlyOnceWith({ sidebarOpen: false, filesPanelOpen: false });
  expect(native.create).not.toHaveBeenCalled();
  expect(native.list).not.toHaveBeenCalled();
});

test('Canvas-only restoration seeds exactly one primary chat and retains the saved page and pin', async () => {
  initial = { tabs: [canvas], activeId: canvas.id };
  await act(async () => root.render(<Harness />));
  expect(state.tabs.filter((tab) => tab.kind === 'chat')).toHaveLength(1);
  expect(state.tabs.find((tab) => tab.id === canvas.id)).toEqual(canvas);
  expect(selectWorkspaceLayout(state, split).hasWorkspaceSplit).toBe(true);
  expect(pin).toHaveBeenCalledExactlyOnceWith(canvas.id);
});

test('ordinary selected chat keeps background canvases out of a new split', async () => {
  initial = { tabs: [chat, canvas], activeId: chat.id };
  await act(async () => root.render(<Harness />));
  expect(split).toBeNull(); expect(state.tabs).toEqual([chat, canvas]);
  expect(pin).not.toHaveBeenCalled(); expect(rails).not.toHaveBeenCalled();
});

test('a Canvas from another thread cannot restore into the current workspace', async () => {
  await act(async () => root.render(<Harness threadId="other-thread" />));
  expect(split).toBeNull(); expect(pin).not.toHaveBeenCalled();
});

test('a manual left split survives later renders within the same thread and provider', async () => {
  await act(async () => root.render(<Harness />));
  const left = { tabId: canvas.id, side: 'left' as const, group: 'canvas' as const };
  await act(async () => manualSplit(left));
  pin.mockClear(); rails.mockClear();
  await act(async () => root.render(<Harness />));
  expect(split).toEqual(left);
  expect(pin).not.toHaveBeenCalled(); expect(rails).not.toHaveBeenCalled();
});
