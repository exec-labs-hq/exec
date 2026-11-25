import { act, useCallback, useRef, useState, type SetStateAction } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { updateCanvasTab } from '../../../../../entities/workspace-tab/model/canvas-tabs.js';
import { closeTab } from '../../../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import { RenameBusyError } from '../../../../../features/studio/public.js';
import { useConsoleDocumentRuntime } from '../useConsoleDocumentRuntime.js';

/** Lets promise continuations settle inside one act scope. */
async function microtasks(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

const ports = vi.hoisted(() => ({
  canvasAgent: {
    state: { run: null as { tabId: string } | null, results: {}, notice: null },
    settleForThreads: vi.fn(async (_ids: ReadonlySet<string>) => true),
    settleForTab: vi.fn(async (_id: string) => true),
  },
  order: [] as string[],
  genericRename: vi.fn(), genericClose: vi.fn(), renameCanvas: vi.fn(),
  closeCanvas: vi.fn(), setTabsCalls: 0, flowError: vi.fn(),
  documentSettle: vi.fn(async (_ids: ReadonlySet<string>) => true),
  canvasSettle: vi.fn(async (_ids: ReadonlySet<string>) => true),
  settleDestructive: null as ((ids: ReadonlySet<string>) => Promise<boolean>) | null,
}));
vi.mock('../../../../../features/projects/public.js', () => ({
  useDestructiveWorkspaceActions: (input: { document: { settleForThreads: (ids: ReadonlySet<string>) => Promise<boolean> } }) => {
    ports.settleDestructive = input.document.settleForThreads; return {};
  },
}));
vi.mock('../../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  useDocumentWriteRuntime: () => ({
    documentAgent: { state: { run: null }, stop: vi.fn() },
    documentAgentRef: { current: { settleForThreads: ports.documentSettle } },
  }),
  useWorkspaceTabLifecycle: () => ({
    closeWorkspaceTab: ports.genericClose, renameWorkspaceTab: ports.genericRename,
  }),
}));
vi.mock('../../../../../features/studio/public.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCanvasAgent: () => ports.canvasAgent,
  useCanvasTabSettle: () => async () => undefined,
}));
vi.mock('../../../../../features/terminal/public.js', () => ({ closeTerminalThread: vi.fn(), suspendTerminalThread: vi.fn() }));
vi.mock('../../../../../platform/tauri/voice.js', () => ({ unbindVoiceConversation: vi.fn() }));

const canvasTab = {
  id: 'canvas-1', kind: 'canvas', title: 'Untitled canvas', projectId: 'cp_1', slug: 'untitled',
  threadId: 'thread', pageId: null,
};
const chatTab = {
  id: 'chat-1', kind: 'chat', title: 'Chat', sessionId: null, threadId: 'thread',
  harnessId: 'codex', selectedModelId: null,
};
const videoTab = { ...canvasTab, id: 'video-1', title: 'Untitled video', projectId: 'cp_2', slug: 'untitled-video', surface: 'editor' };
const initial = { tabs: [canvasTab, videoTab, chatTab], activeId: 'chat-1' } as unknown as WorkspaceTabsState;

type Runtime = ReturnType<typeof useConsoleDocumentRuntime>;
let runtime: Runtime;
let tabs: WorkspaceTabsState;
/** Stand-in for the provider's published callback, wired like ConsoleRuntimeRoot does. */
let publish: (change: { tabId: string; title?: string; pageId?: string | null }) => void;
let host: HTMLDivElement;
let root: Root;

function Harness() {
  const [state, setState] = useState(initial);
  const ref = useRef(state); ref.current = state; tabs = state;
  const setWorkspaceTabs = useCallback((update: SetStateAction<WorkspaceTabsState>) => {
    ports.setTabsCalls += 1; setState(update);
  }, []);
  publish = ({ tabId, ...change }) => setWorkspaceTabs((current) => updateCanvasTab(current, tabId, change));
  runtime = useConsoleDocumentRuntime({
    composer: {}, conversation: { isCanvasFocused: () => false, releaseCanvasPin: vi.fn() },
    root: { setChangesVersion: vi.fn(), setFilesVersion: vi.fn(), setRouteDirect: vi.fn(),
      setWorkspace: vi.fn(), workspace: {}, voice: { actions: { release: vi.fn() } } },
    shell: { setRepositoryFlowError: ports.flowError, setRepositoryFlowFailure: (message: string) => ports.flowError(message), navigate: vi.fn(), runOperation: vi.fn() },
    workspace: { activeThread: { worktreePath: '/work' }, activeThreadId: 'thread',
      activeThreadIdRef: { current: 'thread' }, openThreadWorkspace: vi.fn(), setActiveThreadId: vi.fn(),
      setWorkspaceTabs, reconcileCanvasTabClose: (_thread: string, tab: { id: string }) => {
        setWorkspaceTabs(current => closeTab(current, tab.id)); return true;
      }, workspaceTabs: state, workspaceTabsRef: ref, workspaceTabsByThreadRef: { current: {} } },
    workspaceCommands: { captureCanvasTabClose: () => () => true, renameCanvasTab: ports.renameCanvas, closeCanvasTab: ports.closeCanvas,
      dismissWorkspaceTabs: vi.fn(), settleCanvasThreads: ports.canvasSettle },
  } as never);
  return null;
}
const titleOf = (id: string): string | undefined => tabs.tabs.find((tab) => tab.id === id)?.title;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const mock of [ports.genericRename, ports.genericClose, ports.renameCanvas, ports.closeCanvas, ports.flowError]) mock.mockReset();
  ports.canvasAgent.state.run = null;
  ports.canvasAgent.settleForThreads.mockReset().mockResolvedValue(true);
  ports.canvasAgent.settleForTab.mockReset().mockResolvedValue(true);
  ports.documentSettle.mockReset().mockResolvedValue(true);
  ports.canvasSettle.mockReset().mockResolvedValue(true);
  ports.settleDestructive = null;
  ports.setTabsCalls = 0;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
  ports.setTabsCalls = 0;
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

async function rename(id: string, title: string): Promise<void> {
  await act(async () => { runtime.renameWorkspaceTab(id, title); await microtasks(); });
}

test('a Canvas rename that resolves without an admitted change leaves the generic tab untouched', async () => {
  ports.renameCanvas.mockResolvedValue(undefined); // retired or refused: provider never published
  await rename('canvas-1', 'Retired title');
  expect(ports.renameCanvas).toHaveBeenCalledWith('canvas-1', 'Retired title');
  expect(titleOf('canvas-1')).toBe('Untitled canvas');
  expect(ports.setTabsCalls).toBe(0);
  expect(ports.genericRename).not.toHaveBeenCalled();
  expect(ports.flowError).not.toHaveBeenCalled();
});

test('an admitted Canvas title is published once, only through the provider callback', async () => {
  ports.renameCanvas.mockImplementation(async (tabId: string, title: string) => { publish({ tabId, title }); });
  await rename('canvas-1', 'Landing');
  expect(titleOf('canvas-1')).toBe('Landing');
  expect(ports.setTabsCalls).toBe(1);
  expect(ports.genericRename).not.toHaveBeenCalled();
});

test('a late retired rename cannot overwrite a newer admitted title', async () => {
  let settleRetired!: () => void;
  ports.renameCanvas
    .mockImplementationOnce(() => new Promise<void>((done) => { settleRetired = done; }))
    .mockImplementationOnce(async (tabId: string, title: string) => { publish({ tabId, title }); });
  await rename('canvas-1', 'First (retired)');
  await rename('canvas-1', 'Second (admitted)');
  expect(titleOf('canvas-1')).toBe('Second (admitted)');
  await act(async () => { settleRetired(); await microtasks(); });
  expect(titleOf('canvas-1')).toBe('Second (admitted)');
  expect(ports.setTabsCalls).toBe(1);
});

test('a rejected Canvas rename reports recovery copy and leaves the title alone', async () => {
  ports.renameCanvas.mockRejectedValue(new Error('boom'));
  await rename('canvas-1', 'Nope');
  expect(ports.flowError).toHaveBeenCalledWith('The canvas title could not be saved. Try again.');
  expect(titleOf('canvas-1')).toBe('Untitled canvas');
  expect(ports.setTabsCalls).toBe(0);
});

test('control: an ordinary tab rename delegates to the generic lifecycle only', async () => {
  await rename('chat-1', 'Renamed chat');
  expect(ports.genericRename).toHaveBeenCalledWith('chat-1', 'Renamed chat');
  expect(ports.renameCanvas).not.toHaveBeenCalled();
  expect(ports.setTabsCalls).toBe(0);
});

function settleDestructive(ids: ReadonlySet<string>): Promise<boolean> {
  if (!ports.settleDestructive) throw new Error('Destructive settlement was not composed');
  return ports.settleDestructive(ids);
}

test('destructive actions refuse when Canvas settlement fails after documents settle', async () => {
  const ids = new Set(['thread']);
  ports.canvasSettle.mockResolvedValue(false);
  expect(await settleDestructive(ids)).toBe(false);
  expect(ports.documentSettle).toHaveBeenCalledWith(ids);
  expect(ports.canvasSettle).toHaveBeenCalledWith(ids);
});

test('document refusal prevents Canvas cleanup from starting', async () => {
  ports.documentSettle.mockResolvedValue(false);
  expect(await settleDestructive(new Set(['thread']))).toBe(false);
  expect(ports.canvasSettle).not.toHaveBeenCalled();
});

test('destructive actions await document settlement before the same Canvas thread set', async () => {
  let finish!: (settled: boolean) => void;
  ports.documentSettle.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
  const ids = new Set(['thread', 'other']);
  const waiting = settleDestructive(ids);
  expect(ports.canvasSettle).not.toHaveBeenCalled();
  finish(true);
  expect(await waiting).toBe(true);
  expect(ports.canvasSettle).toHaveBeenCalledExactlyOnceWith(ids);
});

test('Canvas refusal errors propagate before any destructive action can proceed', async () => {
  const failure = new Error('Canvas settlement failed');
  ports.canvasSettle.mockRejectedValue(failure);
  await expect(settleDestructive(new Set(['thread']))).rejects.toBe(failure);
});

function stubConfirm(answer: boolean) {
  const confirm = vi.fn((_message: string) => answer);
  Object.defineProperty(window, 'confirm', { configurable: true, value: confirm });
  return confirm;
}
async function close(id: string): Promise<void> {
  await act(async () => { runtime.closeWorkspaceTab(id); await microtasks(); });
}

test('destructive actions stop a live Canvas agent before its replica is closed', async () => {
  const ids = new Set(['thread']);
  ports.canvasAgent.settleForThreads.mockImplementation(async () => { ports.order.push('agent'); return true; });
  ports.canvasSettle.mockImplementation(async () => { ports.order.push('replica'); return true; });
  ports.order.length = 0;
  expect(await settleDestructive(ids)).toBe(true);
  expect(ports.order).toEqual(['agent', 'replica']);
  expect(ports.canvasAgent.settleForThreads).toHaveBeenCalledWith(ids);
});

test('an unconfirmed Canvas agent stop refuses the destructive action before replica cleanup', async () => {
  ports.canvasAgent.settleForThreads.mockResolvedValue(false);
  expect(await settleDestructive(new Set(['thread']))).toBe(false);
  expect(ports.canvasSettle).not.toHaveBeenCalled();
});

test('closing the Canvas an agent is working on confirms, stops it, then closes', async () => {
  const confirm = stubConfirm(true);
  ports.canvasAgent.state.run = { tabId: 'canvas-1' };
  ports.closeCanvas.mockResolvedValue(true);
  await close('canvas-1');
  expect(confirm).toHaveBeenCalledExactlyOnceWith('An agent is still working on Untitled canvas. Stop it and close?');
  expect(ports.canvasAgent.settleForTab).toHaveBeenCalledExactlyOnceWith('canvas-1');
  expect(ports.closeCanvas).toHaveBeenCalledExactlyOnceWith('canvas-1');
  expect(tabs.tabs.some((tab) => tab.id === 'canvas-1')).toBe(false);
});

test('declining the confirmation keeps the run and the tab', async () => {
  stubConfirm(false);
  ports.canvasAgent.state.run = { tabId: 'canvas-1' };
  await close('canvas-1');
  expect(ports.canvasAgent.settleForTab).not.toHaveBeenCalled();
  expect(ports.closeCanvas).not.toHaveBeenCalled();
  expect(tabs.tabs.some((tab) => tab.id === 'canvas-1')).toBe(true);
});

test('an unconfirmed stop keeps the tab open with reviewed copy', async () => {
  stubConfirm(true);
  ports.canvasAgent.state.run = { tabId: 'canvas-1' };
  ports.canvasAgent.settleForTab.mockResolvedValue(false);
  await close('canvas-1');
  expect(ports.closeCanvas).not.toHaveBeenCalled();
  expect(ports.flowError).toHaveBeenCalledWith("Exec couldn't stop the agent. Try again.");
  expect(tabs.tabs.some((tab) => tab.id === 'canvas-1')).toBe(true);
});

test('closing a Canvas the agent is not working on never asks', async () => {
  const confirm = stubConfirm(true);
  ports.canvasAgent.state.run = { tabId: 'another-canvas' };
  ports.closeCanvas.mockResolvedValue(true);
  await close('canvas-1');
  expect(confirm).not.toHaveBeenCalled();
  expect(ports.closeCanvas).toHaveBeenCalledOnce();
});

test('a rejected video rename names a video, and a rename that is still saving says so', async () => {
  ports.renameCanvas.mockRejectedValueOnce(new Error('boom'));
  await rename('video-1', 'Nope');
  expect(ports.flowError).toHaveBeenLastCalledWith('The video title could not be saved. Try again.');
  ports.renameCanvas.mockRejectedValueOnce(new RenameBusyError({ surface: 'editor' } as never));
  await rename('video-1', 'Second');
  expect(ports.flowError).toHaveBeenLastCalledWith('This video is still saving its previous name. Try again in a moment.');
});
