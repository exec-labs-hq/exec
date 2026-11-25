import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadStoredWorkspaceTabs } from '../../../../../entities/workspace-tab/model/browser-storage.js';
import { newCanvasTab } from '../../../../../entities/workspace-tab/model/canvas-tabs.js';
import { useWorkspaceTabsRuntime } from '../../../../../features/workspace/hooks/useWorkspaceTabsRuntime.js';
import { useConsoleDocumentRuntime } from '../useConsoleDocumentRuntime.js';

const ports = vi.hoisted(() => ({ close: vi.fn(), draftClose: vi.fn(), error: vi.fn(), release: vi.fn() }));
vi.mock('../../../../../features/projects/public.js', () => ({ useDestructiveWorkspaceActions: () => ({}) }));
vi.mock('../../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  useDocumentWriteRuntime: () => ({ documentAgent: { state: { run: null }, stop: vi.fn() },
    documentAgentRef: { current: { settleForThreads: vi.fn(async () => true) } } }),
  useWorkspaceTabLifecycle: () => ({ closeWorkspaceTab: vi.fn(), renameWorkspaceTab: vi.fn() }),
}));
vi.mock('../../../../../features/studio/public.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCanvasAgent: () => ({ state: { run: null, results: {}, notice: null },
    settleForTab: vi.fn(async () => true), settleForThreads: vi.fn(async () => true) }),
  useCanvasTabSettle: () => async () => undefined,
}));
vi.mock('../../../../../features/terminal/public.js', () => ({ closeTerminalThread: vi.fn(), suspendTerminalThread: vi.fn() }));
vi.mock('../../../../../platform/tauri/voice.js', () => ({ unbindVoiceConversation: vi.fn() }));

let root: Root;
let host: HTMLDivElement;
let tabs: ReturnType<typeof useWorkspaceTabsRuntime>;
let documents: ReturnType<typeof useConsoleDocumentRuntime>;
let reopenVersion = 0;
const original = newCanvasTab({ projectId: 'cp_1', slug: 'landing', threadId: 'a', title: 'Landing' });

function Harness({ account = 'one' }: { account?: string }) {
  tabs = useWorkspaceTabsRuntime({ navigation: { setRouteDirect: vi.fn(), setActiveTaskConversationId: vi.fn() } });
  documents = useConsoleDocumentRuntime({
    composer: {}, conversation: { isCanvasFocused: () => true, releaseCanvasPin: ports.release },
    root: { currentUser: { id: account }, workspace: {}, voice: { actions: { release: vi.fn() } },
      setChangesVersion: vi.fn(), setFilesVersion: vi.fn(), setRouteDirect: vi.fn(), setWorkspace: vi.fn() },
    shell: { navigate: vi.fn(), runOperation: vi.fn(), setRepositoryFlowError: ports.error,
      setRepositoryFlowFailure: ports.error },
    workspace: { ...tabs, activeThread: { worktreePath: '/work' } },
    workspaceCommands: { captureCanvasTabClose: () => {
      const version = reopenVersion;
      return () => reopenVersion === version;
    }, closeCanvasTab: ports.close, closeCanvasDraft: ports.draftClose,
      dismissWorkspaceTabs: vi.fn(), settleCanvasThreads: vi.fn(async () => true) },
  } as never);
  return null;
}
const drain = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const ids = (thread: string) => tabs.workspaceTabsByThreadRef.current[thread]?.tabs.map(tab => tab.id);

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks(); localStorage.clear(); reopenVersion = 0;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
  await act(async () => tabs.openThreadWorkspace('a'));
  await act(async () => tabs.setWorkspaceTabs({ tabs: [original], activeId: original.id }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); });

test.each([false, true])('completed native close removes its original cached and stored owner (draft=%s)', async draft => {
  const tab = draft ? { ...original, draft: true as const } : original;
  await act(async () => tabs.setWorkspaceTabs({ tabs: [tab], activeId: tab.id }));
  let resolve!: (value: true | 'closed') => void;
  (draft ? ports.draftClose : ports.close).mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(tab.id); await drain(); });
  await act(async () => tabs.openThreadWorkspace('b'));
  await act(async () => { resolve(draft ? 'closed' : true); await drain(); });
  expect(ids('a')).toEqual([]);
  expect(loadStoredWorkspaceTabs('a')?.tabs).toEqual([]);
  expect(tabs.activeThreadId).toBe('b');
  expect(ports.release).not.toHaveBeenCalled();
  await act(async () => tabs.openThreadWorkspace('a'));
  expect(tabs.workspaceTabs.tabs).toEqual([]);
});

test('a close from the old account cannot remove a new account tab', async () => {
  let resolve!: (value: boolean) => void;
  ports.close.mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(original.id); await drain(); });
  await act(async () => root.render(<Harness account="two" />));
  await act(async () => { resolve(true); await drain(); });
  expect(tabs.workspaceTabs.tabs).toEqual([original]);
  expect(ports.release).not.toHaveBeenCalled();
});

test('a reopened tab with the same native project and ID retains its new owner', async () => {
  let resolve!: (value: boolean) => void;
  ports.close.mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(original.id); await drain(); });
  const reopened = { ...original };
  reopenVersion += 1;
  await act(async () => tabs.setWorkspaceTabs({ tabs: [reopened], activeId: reopened.id }));
  await act(async () => { resolve(true); await drain(); });
  expect(tabs.workspaceTabs.tabs).toEqual([reopened]);
  expect(ports.release).not.toHaveBeenCalled();
});

test('a close finishing in the same batch as a thread switch preserves the destination tabs', async () => {
  let resolve!: (value: boolean) => void;
  ports.close.mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(original.id); await drain(); });
  const destination = newCanvasTab({ projectId: 'cp_2', slug: 'other', threadId: 'b', title: 'Other' });
  tabs.workspaceTabsByThreadRef.current.b = { tabs: [destination], activeId: destination.id };
  await act(async () => { tabs.openThreadWorkspace('b'); resolve(true); await drain(); });
  expect(tabs.activeThreadId).toBe('b');
  expect(tabs.workspaceTabs.tabs).toEqual([destination]);
  expect(ids('a')).toEqual([]);
});


test('a close from an earlier account lifetime stays fenced after returning to that account', async () => {
  let resolve!: (value: boolean) => void;
  ports.close.mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(original.id); await drain(); });
  await act(async () => root.render(<Harness account="two" />));
  await act(async () => root.render(<Harness account="one" />));
  await act(async () => { resolve(true); await drain(); });
  expect(tabs.workspaceTabs.tabs).toEqual([original]);
  expect(ports.release).not.toHaveBeenCalled();
});

test('metadata changes while closing do not strand the successfully closed tab', async () => {
  let resolve!: (value: boolean) => void;
  ports.close.mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { documents.closeWorkspaceTab(original.id); await drain(); });
  await act(async () => tabs.setWorkspaceTabs({ tabs: [{ ...original, title: 'New title' }], activeId: original.id }));
  await act(async () => { resolve(true); await drain(); });
  expect(tabs.workspaceTabs.tabs).toEqual([]);
});

test('draft recovery readmission preserves visible failure and an actionable retry', async () => {
  const draft = { ...original, draft: true as const };
  await act(async () => tabs.setWorkspaceTabs({ tabs: [draft], activeId: draft.id }));
  ports.draftClose.mockImplementationOnce(async () => { reopenVersion += 1; return 'failed'; });
  await act(async () => { documents.closeWorkspaceTab(draft.id); await drain(); });
  expect(ports.error).toHaveBeenCalledWith('Canvas could not be closed. Try again.', expect.any(Function));
  ports.draftClose.mockResolvedValue('closed');
  const retry = ports.error.mock.calls[0]![1] as () => Promise<void>;
  await act(async () => retry());
  expect(tabs.workspaceTabs.tabs).toEqual([]);
});
