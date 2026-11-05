import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useTaskRuntime, type TaskRuntimeStatePort } from '../hooks/useTaskRuntime.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ archiveTaskConversation: vi.fn(), loadTasks: vi.fn() }));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: vi.fn(async (id: string) => {
    if (id === 'task-gone') throw {
      code: 'conversation_unavailable',
      message: 'This conversation is no longer available.',
      retryable: false,
    };
    return { binding: { id } };
  }),
}));
afterEach(() => vi.clearAllMocks());

async function mount() {
  const task = {
    activeTaskConversationRef: { current: null },
    taskState: { scopeId: 'account', tasks: [{ conversationId: 'task-a', updatedAt: 1 }], nextCursor: null },
    setActiveTaskConversationId: vi.fn(), setTaskState: vi.fn(),
    setRestoredConversationSnapshots: vi.fn(), setTaskWorkspaceError: vi.fn(),
  } as unknown as TaskRuntimeStatePort;
  const navigation = {
    confirmLeave: vi.fn(async () => true), navigate: vi.fn(), navigateAfterLeaveConfirmed: vi.fn(),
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
  await act(async () => root.render(<Harness />));
  return { navigation, root, open: (id: string) => runtime.openTaskConversation(id) };
}

test('a listed task opens and a missing one is reported unavailable, so a caller can tell', async () => {
  const view = await mount();
  try {
    await expect(view.open('task-a')).resolves.toBe('opened');
    await expect(view.open('task-gone')).resolves.toBe('unavailable');
    expect(view.navigation.setRouteDirect).toHaveBeenCalledTimes(1);
  } finally { await act(async () => view.root.unmount()); }
});
