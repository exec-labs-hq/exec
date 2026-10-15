import { act, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useDestructiveWorkspaceActions } from '../hooks/useDestructiveWorkspaceActions.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ChatWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useRetainedTerminalTabs } from '../../terminal/runtime/useRetainedTerminalTabs.js';

const native = vi.hoisted(() => ({ archive: vi.fn(), delete: vi.fn() }));
const retained = vi.hoisted(() => new Map<string, number>());
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../../platform/tauri/projects/starts.js', () => ({ startArchiveThreadWorktree: native.archive }));
vi.mock('../../../platform/tauri/projects/workspace.js', () => ({ deleteRepository: native.delete }));
vi.mock('../../terminal/runtime/terminalRuntime.js', () => ({ terminalOwner: {
  retain: (threadId: string, slotId: string) => {
    const key = `${threadId}:${slotId}`;
    retained.set(key, (retained.get(key) ?? 0) + 1);
  },
  release: (threadId: string, slotId: string) => {
    const key = `${threadId}:${slotId}`;
    const count = (retained.get(key) ?? 1) - 1;
    if (count === 0) retained.delete(key); else retained.set(key, count);
  },
} }));
afterEach(() => { vi.clearAllMocks(); retained.clear(); localStorage.clear(); });

function chat(id: string, threadId: string): ChatWorkspaceTab {
  return { id, kind: 'chat', title: id, threadId, sessionId: id, harnessId: 'codex', selectedModelId: null };
}

async function mount() {
  const value = { version: 1, repositories: [{ id: 'repo' }], threads: [{ id: 'thread', repositoryId: 'repo' }] } as Workspace;
  const tabs: WorkspaceTabsState = { activeId: 'terminal', tabs: [
    { id: 'terminal', kind: 'terminal', title: 'Shell', threadId: 'thread', slotId: 'slot', cwd: '/repo', launch: { kind: 'shell' } },
    chat('chat', 'thread'),
  ] };
  let state = tabs;
  let currentWorkspace = value;
  let mountedTerminal = false;
  let actions!: ReturnType<typeof useDestructiveWorkspaceActions>;
  let replaceTabs!: (tabs: WorkspaceTabsState) => void;
  const activeThreadIdRef = { current: 'thread' as string | null };
  const tabsByThreadRef = { current: { thread: tabs } };
  const navigation = { navigate: vi.fn(), setRouteDirect: vi.fn(), goHomeForNewWork: vi.fn() };
  const resume = vi.fn();
  const suspendThread = vi.fn(() => resume);
  const closeThread = vi.fn(async () => {
    expect(mountedTerminal).toBe(false);
    expect(retained.has('thread:slot')).toBe(false);
  });
  const error = vi.fn();
  function TerminalMarker() {
    useLayoutEffect(() => { mountedTerminal = true; return () => { mountedTerminal = false; }; }, []);
    return null;
  }
  function Harness() {
    const [currentTabs, setTabs] = useState(tabs);
    const [workspaceValue, setValue] = useState(value);
    replaceTabs = setTabs;
    state = currentTabs; currentWorkspace = workspaceValue;
    const tabsRef = useRef(currentTabs); tabsRef.current = currentTabs;
    useRetainedTerminalTabs({ activeThreadId: activeThreadIdRef.current, workspaceTabs: currentTabs,
      workspaceTabsByThreadRef: tabsByThreadRef });
    actions = useDestructiveWorkspaceActions({
      document: { settleForThreads: async () => true }, feedback: { setRepositoryFlowError: error },
      navigation,
      operations: { runOperation: async accepted => accepted as never }, terminal: { closeThread, suspendThread },
      voice: { release: vi.fn(async () => {}), unbindConversation: vi.fn(async () => {}) },
      workspace: { activeThreadId: activeThreadIdRef.current, activeThreadIdRef, setActiveThreadId: vi.fn(),
        setTabs, setValue, tabs: currentTabs, tabsByThreadRef, tabsRef, value: workspaceValue },
    });
    return currentTabs.tabs.some(tab => tab.kind === 'terminal') ? <TerminalMarker /> : null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  return { root, resume, suspendThread, closeThread, error, actions, navigation, activeThreadIdRef,
    replaceTabs: (tabs: WorkspaceTabsState) => replaceTabs(tabs), state: () => state, value: () => currentWorkspace };
}

test.each(['archive', 'delete'] as const)('%s detaches terminal ownership before closing and preserves the workspace after failure', async operation => {
  native[operation].mockRejectedValueOnce(new Error('Disk unavailable'));
  const view = await mount();
  try {
    await act(async () => operation === 'archive' ? view.actions.archiveThread('thread') : view.actions.deleteProject('repo'));
    expect(view.closeThread).toHaveBeenCalledWith('thread');
    expect(native[operation]).toHaveBeenCalledOnce();
    expect(view.state().tabs.map(tab => tab.id)).toEqual(['chat']);
    expect(view.value().threads).toHaveLength(1);
    expect(view.suspendThread).toHaveBeenCalledWith('thread');
    expect(view.resume).toHaveBeenCalledOnce();
    expect(view.error).toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('archiving a background thread preserves the active workspace', async () => {
  const view = await mount();
  const other: WorkspaceTabsState = { activeId: 'other', tabs: [chat('other', 'other-thread')] };
  try {
    view.activeThreadIdRef.current = 'other-thread';
    await act(async () => view.replaceTabs(other));
    await act(async () => view.actions.archiveThread('thread'));
    expect(native.archive).toHaveBeenCalledOnce();
    expect(view.navigation.navigate).not.toHaveBeenCalled();
    expect(view.navigation.goHomeForNewWork).not.toHaveBeenCalled();
    expect(view.state()).toEqual(other);
  } finally { await act(async () => view.root.unmount()); }
});

test('project deletion preserves a workspace opened while deletion is pending', async () => {
  let finish!: () => void;
  native.delete.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = await mount();
  const other: WorkspaceTabsState = { activeId: 'other', tabs: [chat('other', 'other-thread')] };
  try {
    let pending!: Promise<void>;
    await act(async () => { pending = view.actions.deleteProject('repo'); });
    view.activeThreadIdRef.current = 'other-thread';
    await act(async () => view.replaceTabs(other));
    await act(async () => { finish(); await pending; });
    expect(view.state()).toEqual(other);
    expect(view.navigation.setRouteDirect).not.toHaveBeenCalled();
    expect(view.navigation.goHomeForNewWork).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});
