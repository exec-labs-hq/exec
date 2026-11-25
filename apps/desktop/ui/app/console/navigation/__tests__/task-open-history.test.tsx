import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';

import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { useTaskRuntime } from '../../../../features/tasks/hooks/useTaskRuntime.js';
import { emptyTaskState } from '../../../../features/tasks/model/task-state.js';
import { useConsoleNavigation } from '../useConsoleNavigation.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../../../platform/tauri/harness/tasks.js', () => ({ archiveTaskConversation: vi.fn(), loadTasks: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: vi.fn(async (id: string) => ({ binding: { id, threadId: null }, readOnly: false })),
}));

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.clearAllMocks();
});

async function mountShell() {
  let state!: {
    route: string;
    activeThreadId: string | null;
    activeTaskId: string | null;
    canBack: boolean;
    canForward: boolean;
    navigate: (target: string) => void;
    closeSettings: () => void;
    goBack: () => void;
    goForward: () => void;
    openTask: (id: string) => Promise<string>;
  };

  function Shell() {
    const [route, setRouteDirect] = useState('home');
    const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
    const [activeTaskId, setActiveTaskConversationId] = useState<string | null>(null);
    const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTabsState>(emptyWorkspaceTabs);
    const activeThreadIdRef = useRef<string | null>(null);
    const activeTaskConversationRef = useRef<string | null>(null);
    const workspaceTabsRef = useRef<WorkspaceTabsState>(workspaceTabs);
    const workspaceTabsByThreadRef = useRef<Record<string, WorkspaceTabsState>>({});
    activeThreadIdRef.current = activeThreadId;
    activeTaskConversationRef.current = activeTaskId;
    workspaceTabsRef.current = workspaceTabs;

    const confirmLeave = async () => true;
    const nav = useConsoleNavigation({
      activeThreadId,
      activeThreadIdRef,
      confirmLeave,
      openProfile: vi.fn(),
      openThreadWorkspace: (threadId) => {
        activeThreadIdRef.current = threadId;
        setActiveTaskConversationId(null);
        setActiveThreadId(threadId);
        setRouteDirect('live');
      },
      setActiveTaskConversationId,
      setActiveThreadId,
      setHomeComposerFocusRequest: vi.fn(),
      setHomeRepositoryId: vi.fn(),
      setHomeWorkMode: vi.fn(),
      setRouteDirect,
      setWorkspaceTabs,
      workspaceTabsByThreadRef,
      workspaceTabsRef,
    });

    const tasks = useTaskRuntime({
      navigation: {
        confirmLeave,
        navigateAfterLeaveConfirmed: nav.navigateAfterLeaveConfirmed,
        captureNavigation: () => ({ current: () => true }),
        setActiveThreadId,
      },
      task: {
        activeTaskConversationId: activeTaskId,
        activeTaskConversationRef,
        accountId: 'account',
        taskState: emptyTaskState(),
        setActiveTaskConversationId,
        setRestoredConversationSnapshots: vi.fn(),
        setTaskState: vi.fn(),
        setTaskWorkspaceError: vi.fn(),
      },
      warmManagedConversationWhenIdle: vi.fn(),
      workspace: {
        activeThreadIdRef,
        workspaceTabsByThreadRef,
        workspaceTabsRef,
        setWorkspaceTabs,
      },
    });

    state = {
      route,
      activeThreadId,
      activeTaskId,
      canBack: nav.canBack,
      canForward: nav.canForward,
      navigate: nav.navigate,
      closeSettings: nav.closeSettings,
      goBack: nav.goBack,
      goForward: nav.goForward,
      openTask: tasks.openTaskConversation,
    };
    return null;
  }

  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(<Shell />));
  return { get: () => state };
}

test('opening a task from Home or a project thread records Back/Forward history without losing the task', async () => {
  const shell = await mountShell();
  expect(shell.get()).toMatchObject({ route: 'home', activeThreadId: null, activeTaskId: null, canBack: false });

  await act(async () => {
    expect(await shell.get().openTask('task-1')).toBe('opened');
  });
  expect(shell.get()).toMatchObject({ route: 'live', activeThreadId: null, activeTaskId: 'task-1', canBack: true });

  await act(async () => { shell.get().goBack(); });
  expect(shell.get()).toMatchObject({ route: 'home', activeThreadId: null, canForward: true });

  await act(async () => { shell.get().goForward(); });
  expect(shell.get()).toMatchObject({ route: 'live', activeThreadId: null, activeTaskId: 'task-1' });

  await act(async () => { shell.get().navigate('thread:thread-1'); });
  expect(shell.get()).toMatchObject({ route: 'live', activeThreadId: 'thread-1', activeTaskId: null });

  await act(async () => {
    expect(await shell.get().openTask('task-2')).toBe('opened');
  });
  expect(shell.get()).toMatchObject({ route: 'live', activeThreadId: null, activeTaskId: 'task-2', canBack: true });

  await act(async () => { shell.get().goBack(); });
  expect(shell.get()).toMatchObject({ route: 'live', activeThreadId: 'thread-1', activeTaskId: null });
});

test('closeSettings exits all visited Settings tabs back to the last non-settings app route while goBack steps per tab', async () => {
  const shell = await mountShell();
  await act(async () => { shell.get().navigate('plans'); });
  await act(async () => { shell.get().navigate('settings'); });
  await act(async () => { shell.get().navigate('settings:agents'); });
  await act(async () => { shell.get().navigate('settings:privacy'); });
  expect(shell.get().route).toBe('settings:privacy');

  await act(async () => { shell.get().goBack(); });
  expect(shell.get().route).toBe('settings:agents');

  await act(async () => { shell.get().closeSettings(); });
  expect(shell.get().route).toBe('plans');
});
