import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';

import { NavigationGuardProvider } from '../../navigation/public.js';
import { useLeaveGuard, useConfirmLeave } from '../../../../components/navigation-guard/public.js';
import { useConsoleNavigation } from '../../navigation/useConsoleNavigation.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const taskPage = vi.hoisted(() => ({ props: null as null | { onFork?: (request: unknown) => void } }));
vi.mock('../../../../features/tasks/public.js', () => ({
  TaskPage: (props: { onFork?: (request: unknown) => void }) => { taskPage.props = props; return null; },
  createPersonalResourceInventory: () => ({}),
  createPersonalResourceResolver: () => ({}),
}));
vi.mock('../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false, dismissWorkspaceTabViews: vi.fn(), releaseTaskBrowserAdmissions: vi.fn() }));
vi.mock('../../../../platform/tauri/personal-resources.js', () => ({ listPersonalResources: vi.fn(), openPersonalResource: vi.fn(), savePersonalResource: vi.fn() }));
vi.mock('../../../../platform/tauri/browser-task.js', () => ({ browserTaskList: vi.fn(), browserTaskOpen: vi.fn() }));
vi.mock('../render/taskResourceViewer.js', () => ({ renderTaskResourceViewer: vi.fn() }));

const { useLiveTaskChatRenderer } = await import('../render/useLiveTaskChatRenderer.js');

const request = { harnessId: 'codex', displayName: 'Codex', text: 'You: hi' };
let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ''; });

/** Real provider, real navigation hook (its withLeaveGuard), and a surface that holds the real guard. */
async function mount(options: { dirty: boolean }) {
  const startFork = vi.fn();
  const setActiveTaskConversationId = vi.fn();
  const setWorkspaceComposerFocusRequest = vi.fn();
  const activeRef = { current: 'task-a' as string | null };
  const askAbout = { startFork } as never;
  function Shell() {
    const confirmLeave = useConfirmLeave();
    const threadRef = useRef<string | null>(null);
    const tabsRef = useRef({}) as never;
    const navigation = useConsoleNavigation({
      activeThreadId: null, activeThreadIdRef: threadRef, confirmLeave, openProfile: vi.fn(), openThreadWorkspace: vi.fn(),
      setActiveTaskConversationId: vi.fn(), setActiveThreadId: vi.fn(), setHomeComposerFocusRequest: vi.fn(),
      setHomeRepositoryId: vi.fn(), setHomeWorkMode: vi.fn(), setRouteDirect: vi.fn(), setWorkspaceTabs: vi.fn(),
      workspaceTabsByThreadRef: useRef({}) as never, workspaceTabsRef: tabsRef,
    });
    useLeaveGuard(async () => (options.dirty ? 'unsaved' : 'allow'));
    const render = useLiveTaskChatRenderer({
      conversation: { activeTask: null, activeTaskSnapshot: undefined, composerClearance: { height: 0, gap: 0 }, setWorkspaceComposerFocusRequest } as never,
      root: { currentUser: null, routeState: { isLive: true }, conversationResumeStates: {}, taskRuntimeState: { activeTaskConversationRef: activeRef, setActiveTaskConversationId, refreshTasks: vi.fn() }, setHarnessConversationStates: vi.fn() } as never,
      review: {} as never, workspace: { activeThread: null } as never,
      shell: { withLeaveGuard: navigation.withLeaveGuard, navigate: vi.fn() } as never,
      workspaceCommands: {} as never, onTaskPanelPresentation: vi.fn(), askAbout,
    });
    return render('task-a');
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<NavigationGuardProvider><Shell /></NavigationGuardProvider>));
  const click = async (label: string) => act(async () => {
    [...document.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
  });
  const fork = async () => act(async () => { taskPage.props!.onFork!(request); });
  return { startFork, setActiveTaskConversationId, setWorkspaceComposerFocusRequest, activeRef, click, fork };
}

test('a refused leave changes neither the pending fork nor the open task', async () => {
  const h = await mount({ dirty: true });
  await h.fork();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(h.startFork).not.toHaveBeenCalled();
  expect(h.setActiveTaskConversationId).not.toHaveBeenCalled();
  expect(h.activeRef.current).toBe('task-a');
  await h.click('Stay');
  expect(h.startFork).not.toHaveBeenCalled();
  expect(h.setActiveTaskConversationId).not.toHaveBeenCalled();
  expect(h.activeRef.current).toBe('task-a');
});

test('an accepted leave starts the fork and then leaves the task', async () => {
  const h = await mount({ dirty: true });
  await h.fork();
  await h.click('Leave without saving');
  expect(h.startFork).toHaveBeenCalledWith('codex', expect.objectContaining({ pastedText: 'You: hi', text: '' }));
  expect(h.setActiveTaskConversationId).toHaveBeenCalledWith(null);
  expect(h.activeRef.current).toBeNull();
  expect(h.setWorkspaceComposerFocusRequest).toHaveBeenCalled();
});

test('with nothing unsaved the fork proceeds without a prompt', async () => {
  const h = await mount({ dirty: false });
  await h.fork();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(h.startFork).toHaveBeenCalledOnce();
  expect(h.activeRef.current).toBeNull();
});

test('a fork confirmed after a different task opened is dropped instead of attaching to the wrong task', async () => {
  const h = await mount({ dirty: true });
  await h.fork();
  h.activeRef.current = 'task-b';
  await h.click('Leave without saving');
  expect(h.startFork).not.toHaveBeenCalled();
  expect(h.setActiveTaskConversationId).not.toHaveBeenCalled();
  expect(h.activeRef.current).toBe('task-b');
});
