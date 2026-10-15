import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useTaskRuntime, type TaskRuntimeStatePort } from '../hooks/useTaskRuntime.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';

const archive = vi.hoisted(() => vi.fn());
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ archiveTaskConversation: archive }));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: vi.fn(async () => ({ binding: { id: 'task-a' } })),
}));
afterEach(() => vi.clearAllMocks());

function mount(confirmLeave = vi.fn(async () => true)) {
  const task = {
    activeTaskConversationId: 'task-a',
    activeTaskConversationRef: { current: 'task-a' },
    taskState: { scopeId: 'account', tasks: [{ conversationId: 'task-a' }], nextCursor: null },
    setActiveTaskConversationId: vi.fn(), setTaskState: vi.fn(),
    setRestoredConversationSnapshots: vi.fn(), setTaskWorkspaceError: vi.fn(),
  } as unknown as TaskRuntimeStatePort;
  const navigation = {
    confirmLeave, navigate: vi.fn(), navigateAfterLeaveConfirmed: vi.fn(),
    withLeaveGuard: vi.fn(), setActiveThreadId: vi.fn(), setRouteDirect: vi.fn(),
  };
  let runtime!: ReturnType<typeof useTaskRuntime>;
  const root = createRoot(document.createElement('div'));
  function Harness() {
    runtime = useTaskRuntime({ task, navigation, warmManagedConversationWhenIdle: vi.fn(), workspace: {
      activeThreadIdRef: { current: null }, workspaceTabsByThreadRef: { current: {} },
      workspaceTabsRef: { current: emptyWorkspaceTabs() }, setWorkspaceTabs: vi.fn(),
    } });
    return null;
  }
  return { task, navigation, root, render: async () => act(async () => root.render(<Harness />)),
    archive: () => runtime.archiveTask('task-a'), open: () => runtime.openTaskConversation('task-a') };
}

test('a refused leave prevents archiving the active task', async () => {
  const view = mount(vi.fn(async () => false));
  await view.render();
  try {
    await act(async () => view.archive());
    expect(archive).not.toHaveBeenCalled();
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('background task archive does not invoke the unrelated active surface guard', async () => {
  const view = mount(vi.fn(async () => false));
  view.task.activeTaskConversationRef.current = 'task-b';
  await view.render();
  try {
    await act(async () => view.archive());
    expect(archive).toHaveBeenCalledWith('task-a');
    expect(view.navigation.confirmLeave).not.toHaveBeenCalled();
    expect(view.task.activeTaskConversationRef.current).toBe('task-b');
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an earlier open callback cannot admit a task during or after its archive', async () => {
  let finish!: () => void;
  archive.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = mount();
  view.task.activeTaskConversationRef.current = 'task-b';
  let open!: () => void;
  view.navigation.withLeaveGuard.mockImplementation(action => { open = action; });
  await view.render();
  try {
    view.open();
    let pending!: Promise<void>;
    await act(async () => { pending = view.archive(); });
    await act(async () => open());
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    await act(async () => { finish(); await pending; });
    await act(async () => open());
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.task.activeTaskConversationRef.current).toBe('task-b');
  } finally { await act(async () => view.root.unmount()); }
});

test('a failed archive releases admission so the task can be reopened', async () => {
  archive.mockRejectedValueOnce(new Error('Unavailable'));
  const view = mount();
  view.task.activeTaskConversationRef.current = 'task-b';
  view.navigation.withLeaveGuard.mockImplementation(action => action());
  await view.render();
  try {
    await act(async () => view.archive());
    await act(async () => view.open());
    expect(view.task.setActiveTaskConversationId).toHaveBeenCalledWith('task-a');
    expect(view.task.activeTaskConversationRef.current).toBe('task-a');
  } finally { await act(async () => view.root.unmount()); }
});

test('successful active archive navigates through the already confirmed transition', async () => {
  const view = mount();
  await view.render();
  try {
    await act(async () => view.archive());
    expect(view.navigation.confirmLeave).toHaveBeenCalledOnce();
    expect(view.navigation.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('home');
    expect(view.navigation.navigate).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('archive completion preserves a different task opened during the request', async () => {
  let finish!: () => void;
  archive.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = mount();
  await view.render();
  try {
    await act(async () => {
      const pending = view.archive();
      await Promise.resolve();
      view.task.activeTaskConversationRef.current = 'task-b';
      finish();
      await pending;
    });
    expect(view.task.activeTaskConversationRef.current).toBe('task-b');
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});
