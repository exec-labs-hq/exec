import { act, useCallback, useRef, useState, type SetStateAction } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { closeTab } from '../../../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import { useConsoleDocumentRuntime } from '../useConsoleDocumentRuntime.js';

async function microtasks(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

const ports = vi.hoisted(() => ({
  closeCanvas: vi.fn(), discard: vi.fn(), flowError: vi.fn(), flowFailure: vi.fn(), releasePin: vi.fn(), genericClose: vi.fn(),
}));
vi.mock('../../../../../features/projects/public.js', () => ({ useDestructiveWorkspaceActions: () => ({}) }));
vi.mock('../../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  useDocumentWriteRuntime: () => ({ documentAgent: { state: { run: null }, stop: vi.fn() }, documentAgentRef: { current: { settleForThreads: vi.fn(async () => true) } } }),
  useWorkspaceTabLifecycle: () => ({ closeWorkspaceTab: ports.genericClose, renameWorkspaceTab: vi.fn() }),
}));
vi.mock('../../../../../features/studio/public.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCanvasAgent: () => ({ state: { run: null, results: {}, notice: null }, settleForTab: vi.fn(async () => true), settleForThreads: vi.fn(async () => true) }),
  useCanvasTabSettle: () => async () => undefined,
}));
vi.mock('../../../../../features/terminal/public.js', () => ({ closeTerminalThread: vi.fn(), suspendTerminalThread: vi.fn() }));
vi.mock('../../../../../platform/tauri/voice.js', () => ({ unbindVoiceConversation: vi.fn() }));

const draft = { id: 'draft-1', kind: 'canvas', title: 'Untitled canvas', projectId: 'cp_1', slug: 'untitled', threadId: 'thread', pageId: null, draft: true };
const saved = { id: 'saved-1', kind: 'canvas', title: 'Landing', projectId: 'cp_2', slug: 'landing', threadId: 'thread', pageId: null };
const chat = { id: 'chat-1', kind: 'chat', title: 'Chat', sessionId: null, threadId: 'thread', harnessId: 'codex', selectedModelId: null };
const initial = { tabs: [draft, saved, chat], activeId: 'chat-1' } as unknown as WorkspaceTabsState;

let runtime: ReturnType<typeof useConsoleDocumentRuntime>;
let tabs: WorkspaceTabsState;
let host: HTMLDivElement;
let root: Root;
let threadRef: { current: string };

function Harness() {
  const [state, setState] = useState(initial);
  const ref = useRef(state); ref.current = state; tabs = state;
  const setWorkspaceTabs = useCallback((update: SetStateAction<WorkspaceTabsState>) => setState(update), []);
  runtime = useConsoleDocumentRuntime({
    composer: {}, conversation: { isCanvasFocused: () => true, releaseCanvasPin: ports.releasePin },
    root: { setChangesVersion: vi.fn(), setFilesVersion: vi.fn(), setRouteDirect: vi.fn(), setWorkspace: vi.fn(), workspace: {}, voice: { actions: { release: vi.fn() } } },
    shell: { setRepositoryFlowError: ports.flowError, setRepositoryFlowFailure: ports.flowFailure, navigate: vi.fn(), runOperation: vi.fn() },
    workspace: { activeThread: { worktreePath: '/work' }, activeThreadId: 'thread', activeThreadIdRef: threadRef, openThreadWorkspace: vi.fn(), setActiveThreadId: vi.fn(), setWorkspaceTabs, reconcileCanvasTabClose: (_thread: string, tab: { id: string }) => {
        setWorkspaceTabs(current => closeTab(current, tab.id)); return true;
      }, workspaceTabs: state, workspaceTabsRef: ref, workspaceTabsByThreadRef: { current: {} } },
    workspaceCommands: { captureCanvasTabClose: () => () => true, closeCanvasTab: ports.closeCanvas, closeCanvasDraft: ports.discard, renameCanvasTab: vi.fn(), dismissWorkspaceTabs: vi.fn(), settleCanvasThreads: vi.fn(async () => true) },
  } as never);
  return null;
}
const ids = () => tabs.tabs.map((tab) => tab.id);
const close = (id: string) => act(async () => { runtime.closeWorkspaceTab(id); await microtasks(); });

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const mock of Object.values(ports)) mock.mockReset();
  ports.closeCanvas.mockResolvedValue(true);
  threadRef = { current: 'thread' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('closing an unsaved canvas asks first, and once it is discarded the tab and its pin go', async () => {
  ports.discard.mockResolvedValue('closed');
  await close('draft-1');
  expect(ports.discard).toHaveBeenCalledWith('draft-1');
  expect(ports.closeCanvas).not.toHaveBeenCalled();
  expect(ids()).toEqual(['saved-1', 'chat-1']);
  expect(ports.releasePin).toHaveBeenCalledOnce();
});

test('keeping an unsaved canvas leaves its tab open and says nothing', async () => {
  ports.discard.mockResolvedValue('cancelled');
  await close('draft-1');
  expect(ids()).toEqual(['draft-1', 'saved-1', 'chat-1']);
  expect(ports.flowError).not.toHaveBeenCalled();
});

test('a discard that fails keeps the tab and reports fixed recovery copy', async () => {
  ports.discard.mockResolvedValue('failed');
  await close('draft-1');
  expect(ids()).toEqual(['draft-1', 'saved-1', 'chat-1']);
  expect(ports.flowFailure).toHaveBeenCalledWith('Canvas could not be closed. Try again.', expect.any(Function));
});

test('a failed saved-canvas close offers scoped retry without silently swallowing failure', async () => {
  ports.closeCanvas.mockResolvedValueOnce(false);
  await close('saved-1');
  expect(ports.flowFailure).toHaveBeenCalledWith('Canvas could not be closed. Try again.', expect.any(Function));
  const retry = ports.flowFailure.mock.calls[0]![1] as () => Promise<void>;
  await act(async () => retry());
  expect(ports.closeCanvas).toHaveBeenLastCalledWith('saved-1');
  expect(ids()).toEqual(['draft-1', 'chat-1']);
});

test('an old-thread failure cannot publish an error or touch the tab', async () => {
  let finish!: (result: string) => void;
  ports.discard.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await close('draft-1');
  threadRef.current = 'another-thread';
  await act(async () => { finish('failed'); await microtasks(); });
  expect(ids()).toEqual(['draft-1', 'saved-1', 'chat-1']);
  expect(ports.releasePin).not.toHaveBeenCalled();
  expect(ports.flowError).not.toHaveBeenCalled();
  expect(ports.flowFailure).not.toHaveBeenCalled();
});

// Regression: native had already closed the canvas, so a thread change used to strand a tab with no session.
test('a canvas native already closed still loses its tab when the thread changed meanwhile', async () => {
  let finish!: (result: string) => void;
  ports.discard.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await close('draft-1');
  threadRef.current = 'another-thread';
  await act(async () => { finish('closed'); await microtasks(); });
  expect(ids()).toEqual(['saved-1', 'chat-1']);
  expect(ports.flowFailure).not.toHaveBeenCalled();
});

test('a saved canvas closes the way it always did, without any question', async () => {
  await close('saved-1');
  expect(ports.discard).not.toHaveBeenCalled();
  expect(ports.closeCanvas).toHaveBeenCalledWith('saved-1');
  expect(ids()).toEqual(['draft-1', 'chat-1']);
});
