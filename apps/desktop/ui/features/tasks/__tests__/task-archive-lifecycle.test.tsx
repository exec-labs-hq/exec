import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useTaskRuntime, type TaskRuntimeStatePort } from '../hooks/useTaskRuntime.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';

const archive = vi.hoisted(() => vi.fn());
const loadTasks = vi.hoisted(() => vi.fn());
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ archiveTaskConversation: archive, loadTasks }));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: vi.fn(async () => ({ binding: { id: 'task-a' } })),
}));
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

function mount(confirmLeave = vi.fn(async () => true)) {
  const prior = { conversationId: 'task-a', updatedAt: 100 };
  const task = {
    activeTaskConversationId: 'task-a',
    activeTaskConversationRef: { current: 'task-a' },
    taskState: { scopeId: 'account', tasks: [prior], nextCursor: null },
    setActiveTaskConversationId: vi.fn(), setTaskState: vi.fn(),
    setRestoredConversationSnapshots: vi.fn(), setTaskWorkspaceError: vi.fn(),
  } as unknown as TaskRuntimeStatePort;
  const navigation = {
    confirmLeave, navigate: vi.fn(), navigateAfterLeaveConfirmed: vi.fn(),
    captureNavigation: () => ({ current: () => true }), setActiveThreadId: vi.fn(), setRouteDirect: vi.fn(),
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
    setScope: async (scopeId: string) => {
      (task as { taskState: object }).taskState = { ...task.taskState, scopeId };
      await act(async () => root.render(<Harness />));
    },
    archive: () => runtime.archiveTask('task-a'), open: () => act(async () => { await runtime.openTaskConversation('task-a'); }),
    openPending: () => runtime.openTaskConversation('task-a') };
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

test('an open waiting on leave confirmation cannot admit a task that starts archiving', async () => {
  let finish!: () => void;
  let confirm!: (allowed: boolean) => void;
  archive.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = mount(vi.fn(() => new Promise<boolean>(resolve => { confirm = resolve; })));
  view.task.activeTaskConversationRef.current = 'task-b';
  await view.render();
  try {
    const opening = view.openPending();
    await act(async () => { await Promise.resolve(); });
    let pending!: Promise<void>;
    await act(async () => { pending = view.archive(); });
    let outcome: unknown;
    await act(async () => { confirm(true); outcome = await opening; });
    expect(outcome).toBe('superseded');
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    await act(async () => { finish(); await pending; });
    expect(view.task.activeTaskConversationRef.current).toBe('task-b');
  } finally { await act(async () => view.root.unmount()); }
});

test('a failed archive releases admission so the task can be reopened', async () => {
  archive.mockRejectedValueOnce(new Error('Unavailable'));
  const view = mount();
  view.task.activeTaskConversationRef.current = 'task-b';
  await view.render();
  try {
    await act(async () => view.archive());
    await view.open();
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

test('an account change during leave confirmation prevents the archive request', async () => {
  let confirm!: (allowed: boolean) => void;
  const view = mount(vi.fn(() => new Promise<boolean>(resolve => { confirm = resolve; })));
  await view.render();
  try {
    const pending = view.archive();
    await view.setScope('other');
    await act(async () => { confirm(true); await pending; });
    expect(archive).not.toHaveBeenCalled();
    expect(view.task.setTaskState).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});
const unresponsive = { code: 'host_unresponsive', message: 'x', retryable: true };
const page = (ids: string[], nextCursor: string | null = null, scopeId = 'account') =>
  ({ scopeId, nextCursor, tasks: ids.map((id, i) => ({ conversationId: id, updatedAt: 100 - i })) });
const pageAt = (rows: [string, number][], nextCursor: string | null, scopeId = 'account') =>
  ({ scopeId, nextCursor, tasks: rows.map(([conversationId, updatedAt]) => ({ conversationId, updatedAt })) });
const settle = (view: ReturnType<typeof mount>, ms: number) => act(async () => {
  const p = view.archive(); await vi.advanceTimersByTimeAsync(ms); await p;
});

test('an archive that outlives the watchdog is reconciled from the authoritative task list', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValueOnce(page(['task-a'])).mockResolvedValueOnce(page([]));
  const view = mount();
  await view.render();
  try {
    await act(async () => { const p = view.archive(); await vi.advanceTimersByTimeAsync(20_000); await p; });
    expect(archive).toHaveBeenCalledOnce();
    expect(loadTasks).toHaveBeenCalledTimes(2);
    expect(view.task.setTaskState).toHaveBeenCalled();
    expect(view.navigation.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('home');
    expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an unresolved archive stops polling after a bounded number of reads and reports the failure', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(page(['task-a']));
  const view = mount();
  await view.render();
  try {
    await act(async () => { const p = view.archive(); await vi.advanceTimersByTimeAsync(120_000); await p; });
    expect(loadTasks.mock.calls.length).toBeGreaterThan(1);
    expect(loadTasks.mock.calls.length).toBeLessThanOrEqual(10);
    expect(archive).toHaveBeenCalledOnce();
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a definite archive failure is not reconciled by polling', async () => {
  archive.mockRejectedValueOnce(new Error('Unavailable'));
  const view = mount();
  await view.render();
  try {
    await act(async () => view.archive());
    expect(loadTasks).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an absent task older than a full page is outside the page and proves nothing', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(pageAt([['task-x', 300], ['task-y', 200]], 'more'));
  const view = mount();
  await view.render();
  try {
    await settle(view, 120_000);
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an absent task inside the covered range of a full page is archived', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(pageAt([['task-x', 300], ['task-y', 50]], 'more'));
  const view = mount();
  await view.render();
  try {
    await settle(view, 10_000);
    expect(view.navigation.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('home');
  } finally { await act(async () => view.root.unmount()); }
});

test('a page from another account scope never proves the archive', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(page([], null, 'other'));
  const view = mount();
  await view.render();
  try {
    await settle(view, 120_000);
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an account switch A to B to A during reconciliation makes the late poll inert', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(page([]));
  const view = mount();
  await view.render();
  try {
    const p = view.archive();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await view.setScope('b');
    await view.setScope('account');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); await p; });
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
    expect(view.task.setTaskState).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('unmounting during reconciliation stops reads and writes', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockResolvedValue(page([]));
  const view = mount();
  await view.render();
  await act(async () => {
    const p = view.archive();
    await vi.advanceTimersByTimeAsync(1_000);
    view.root.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    await p;
  });
  expect(loadTasks).not.toHaveBeenCalled();
  expect(view.task.setTaskState).not.toHaveBeenCalled();
  expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
});

test('a stuck read cannot extend reconciliation beyond the deadline or overlap another read', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce(unresponsive);
  loadTasks.mockImplementation(() => new Promise(() => {}));
  const view = mount();
  await view.render();
  try {
    await settle(view, 41_000);
    expect(loadTasks).toHaveBeenCalledOnce();
    expect(view.task.setTaskWorkspaceError).toHaveBeenCalled();
    expect(archive).toHaveBeenCalledOnce();
  } finally { await act(async () => view.root.unmount()); }
});

test('the shell 45s unary deadline (engine_unavailable) is reconciled, not a failed archive', async () => {
  vi.useFakeTimers();
  archive.mockRejectedValueOnce({ code: 'engine_unavailable', message: 'x', retryable: true });
  loadTasks.mockResolvedValue(page([]));
  const view = mount();
  await view.render();
  try {
    await settle(view, 10_000);
    expect(archive).toHaveBeenCalledOnce();
    expect(view.navigation.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('home');
    expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});
