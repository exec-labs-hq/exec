import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { newCanvasTab } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import { useCanvasTabCommands } from '../../runtime/useCanvasTabCommands.js';
import type { CanvasTabCommands } from '../../model/contracts.js';

const native = vi.hoisted(() => ({ create: vi.fn(), list: vi.fn() }));
const owner = vi.hoisted(() => ({
  lifetimeKey: 'account/thread',
  refusal: vi.fn((_projectId: string | null): string | null => null),
  registerRetirement: vi.fn((_listener: () => void) => () => {}),
  renameTab: vi.fn(), closeTab: vi.fn(), requestReopen: vi.fn(), settleForThreads: vi.fn(),
  askDraftClose: vi.fn(), publishNamed: vi.fn(), keepDraft: vi.fn(), discardDraft: vi.fn(), isDraftEmpty: vi.fn(() => false),
}));
export { native, owner };
vi.mock('../../../../platform/tauri/studio/projects.js', () => ({
  studioProjectCreate: native.create, studioProjectList: native.list,
}));
vi.mock('../../runtime/workspace-context.js', () => ({ useStudioWorkspace: () => owner }));

export const original = newCanvasTab({
  projectId: 'cp_existing', slug: 'existing', threadId: 'thread',
  title: 'Local title', pageId: 'page-2',
});
export const pin = vi.fn();
export const releasePin = vi.fn();
export const onError = vi.fn();
export const setSplit = vi.fn();
export let commands: CanvasTabCommands;
export let state: WorkspaceTabsState;
export let root: Root;
let host: HTMLDivElement;
let initial: WorkspaceTabsState;
export let queueTabs: (update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export function project(slug: string, missing = false) {
  return { slug, projectId: `cp_${slug}`, title: `Title ${slug}`, missing,
    pages: missing ? [] : [{ id: '0:1', name: 'Page 1', file: 'pages/0_1.jsonl' }],
    updatedAt: missing ? null : '2026-10-10T00:00:00.000Z' };
}
export function Harness({ threadId = 'thread', allowReveal }: { threadId?: string; allowReveal?: boolean }) {
  const [tabs, setTabs] = useState(initial);
  queueTabs = setTabs;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  state = tabs;
  commands = useCanvasTabCommands({
    activeThreadId: threadId, allowReveal, workspaceTabsRef: tabsRef, setWorkspaceTabs: setTabs,
    setRouteDirect: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
    setWorkspaceSplit: setSplit, pinCanvas: pin, releaseCanvasPin: releasePin, onError,
  });
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks(); native.create.mockReset(); native.list.mockReset();
  owner.registerRetirement.mockReset().mockImplementation(() => () => {});
  owner.lifetimeKey = 'account/thread';
  owner.askDraftClose.mockReset(); owner.publishNamed.mockReset(); owner.keepDraft.mockReset(); owner.discardDraft.mockReset(); owner.isDraftEmpty.mockReset();
  initial = { tabs: [], activeId: '' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

export function setInitial(tabs: WorkspaceTabsState) { initial = tabs; }
