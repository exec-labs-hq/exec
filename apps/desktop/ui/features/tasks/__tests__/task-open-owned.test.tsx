import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useTaskRuntime, type TaskRuntimeStatePort } from '../hooks/useTaskRuntime.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';

const open = vi.hoisted(() => vi.fn());
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ archiveTaskConversation: vi.fn(), loadTasks: vi.fn() }));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: open }));
afterEach(() => vi.clearAllMocks());

const snapshot = (id: string, readOnly = false) => ({ binding: { id, threadId: 'thread' }, readOnly });

/** The task list is empty or on another page: only native ownership can admit these ids. */
function mount(confirmLeave = vi.fn(async () => true)) {
  const warm = vi.fn();
  const intent = { live: true };
  const task = {
    activeTaskConversationRef: { current: null as string | null },
    accountId: 'account',
    taskState: { loaded: true, tasks: [], nextCursor: 'more' },
    setActiveTaskConversationId: vi.fn(), setTaskState: vi.fn(),
    setRestoredConversationSnapshots: vi.fn(), setTaskWorkspaceError: vi.fn(),
  } as unknown as TaskRuntimeStatePort;
  const navigation = {
    confirmLeave, navigate: vi.fn(), navigateAfterLeaveConfirmed: vi.fn(),
    captureNavigation: () => ({ current: () => intent.live }), setActiveThreadId: vi.fn(),
  };
  let runtime!: ReturnType<typeof useTaskRuntime>;
  const root = createRoot(document.createElement('div'));
  function Harness() {
    runtime = useTaskRuntime({ task, navigation, warmManagedConversationWhenIdle: warm, workspace: {
      activeThreadIdRef: { current: null }, workspaceTabsByThreadRef: { current: {} },
      workspaceTabsRef: { current: emptyWorkspaceTabs() }, setWorkspaceTabs: vi.fn(),
    } });
    return null;
  }
  return { task, navigation, warm, root, intent,
    render: () => act(async () => root.render(<Harness />)),
    setAccount: async (accountId: string) => {
      (task as { accountId: string }).accountId = accountId;
      await act(async () => root.render(<Harness />));
    },
    start: (id: string) => runtime.openTaskConversation(id) as Promise<unknown>,
    flush: () => act(async () => { await Promise.resolve(); }),
    open: async (id: string) => { let r: unknown; await act(async () => { r = await runtime.openTaskConversation(id); }); return r; } };
}

test('archived history absent from the loaded list opens without warming a worker', async () => {
  open.mockResolvedValue(snapshot('archived-1', true));
  const view = mount(); await view.render();
  try {
    expect(await view.open('archived-1')).toBe('opened');
    expect(view.task.setActiveTaskConversationId).toHaveBeenCalledWith('archived-1');
    expect(view.task.activeTaskConversationRef.current).toBe('archived-1');
    expect(view.navigation.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('live');
    expect(view.task.setRestoredConversationSnapshots).toHaveBeenCalled();
    expect(view.warm).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an owned active task outside the loaded page opens and warms normally', async () => {
  open.mockResolvedValue(snapshot('older-1'));
  const view = mount(); await view.render();
  try {
    expect(await view.open('older-1')).toBe('opened');
    expect(view.warm).toHaveBeenCalledWith('older-1');
  } finally { await act(async () => view.root.unmount()); }
});

test('opening an empty configured bot shows its saved workspace without booting an agent', async () => {
  open.mockResolvedValue({ ...snapshot('empty-bot'),
    binding: { id: 'empty-bot', threadId: 'thread', nativeSessionId: null, adapterVersion: null }, items: [] });
  const view = mount(); await view.render();
  try {
    expect(await view.open('empty-bot')).toBe('opened');
    expect(view.task.setActiveTaskConversationId).toHaveBeenCalledWith('empty-bot');
    expect(view.warm).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a newer explicit navigation during the lookup makes the open inert', async () => {
  let finish!: (value: unknown) => void;
  open.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const view = mount(); await view.render();
  try {
    const pending = view.start('archived-1');
    view.intent.live = false;
    await act(async () => { finish(snapshot('archived-1', true)); });
    expect(await pending).toBe('superseded');
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.navigation.confirmLeave).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a foreign or missing conversation is unavailable and leaves the current view alone', async () => {
  open.mockRejectedValue({ code: 'conversation_unavailable', message: 'This conversation is no longer available.', retryable: false });
  const view = mount(); await view.render();
  try {
    expect(await view.open('foreign')).toBe('unavailable');
    expect(view.navigation.confirmLeave).not.toHaveBeenCalled();
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
    expect(view.task.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a temporary lookup failure preserves the view and reports an opening failure', async () => {
  open.mockRejectedValue({ code: 'workspace_unavailable', message: 'Try opening this task again.', retryable: true });
  const view = mount(); await view.render();
  try {
    expect(await view.open('older-1')).toBe('failed');
    expect(view.task.setTaskWorkspaceError).toHaveBeenCalledWith("Couldn't open this conversation. Try again.");
    expect(view.navigation.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a refused leave opens nothing', async () => {
  open.mockResolvedValue(snapshot('archived-1'));
  const view = mount(vi.fn(async () => false)); await view.render();
  try {
    expect(await view.open('archived-1')).toBe('declined');
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.task.setRestoredConversationSnapshots).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('an account change during lookup or leave confirmation makes the late open inert', async () => {
  let confirm!: (ok: boolean) => void;
  open.mockResolvedValue(snapshot('archived-1'));
  const view = mount(vi.fn(() => new Promise<boolean>(resolve => { confirm = resolve; }))); await view.render();
  try {
    const pending = view.start('archived-1');
    await view.flush();
    await view.setAccount('other');
    await act(async () => { confirm(true); await pending; });
    expect(view.task.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(view.task.setRestoredConversationSnapshots).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('a fast switch lets only the newest owned open commit', async () => {
  const finish: Record<string, (value: unknown) => void> = {};
  open.mockImplementation((id: string) => new Promise(resolve => { finish[id] = resolve; }));
  const view = mount(); await view.render();
  try {
    const a = view.start('old');
    const b = view.start('new');
    await view.flush();
    await act(async () => { finish.new!(snapshot('new')); });
    await act(async () => { finish.old!(snapshot('old')); });
    const [first, second] = await Promise.all([a, b]);
    expect(second).toBe('opened');
    expect(first).toBe('superseded');
    expect(view.task.activeTaskConversationRef.current).toBe('new');
    expect(view.task.setActiveTaskConversationId).toHaveBeenCalledTimes(1);
  } finally { await act(async () => view.root.unmount()); }
});
