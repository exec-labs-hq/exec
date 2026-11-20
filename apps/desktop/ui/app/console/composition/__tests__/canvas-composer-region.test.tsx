import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { ConsoleComposerSurfaceProps } from '../ConsoleComposerSurface.js';
import { ConsoleComposerRegion } from '../ConsoleComposerRegion.js';
import type { ConsoleCompositionPorts } from '../model/ports.js';
import { useConsoleCanvasComposer } from '../runtime/useConsoleCanvasComposer.js';

const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../ConsoleComposerSurface.js', () => ({
  ConsoleComposerSurface: (props: unknown) => { seen.props = props; return null; },
}));

const swarmApi = vi.hoisted(() => ({ get: vi.fn(async () => ({ enabled: false })), set: vi.fn() }));
vi.mock('../../../../features/orchestration/api/swarm.js', () => ({
  orchestrationGetSwarm: swarmApi.get, orchestrationSetSwarm: swarmApi.set,
}));

const tab = { id: 'canvas-a', kind: 'canvas', threadId: 'thread-a', projectId: 'cp_1', slug: 'a', title: 'Sunrise', pageId: null };
const chat = { id: 'chat', kind: 'chat', threadId: 'thread-a', sessionId: 's', harnessId: 'codex', selectedModelId: 'm', title: 'Chat' };
const canvasAgent = () => ({
  state: { run: null, results: {}, notice: null }, start: vi.fn(() => true), stop: vi.fn(), respond: vi.fn(),
  undoRun: vi.fn(), reclaim: vi.fn(), dismissNotice: vi.fn(), settleForThreads: vi.fn(), settleForTab: vi.fn(),
});
const promptDestination: ConsoleCompositionPorts['composer']['promptDestination'] = {
  workspaceSelector: vi.fn(() => null),
  handoff: undefined,
  created: vi.fn(),
};
const ports = (promptCanvas: unknown, states: Record<string, string> = {}) => ({
  composer: { promptDestination, taskComposerRuntime: {}, ensureHarnessSession: vi.fn(), submitHarnessText: vi.fn() },
  conversation: { promptDocument: null, promptCanvas, composerOwnerTab: chat, activateWorkspaceTab: vi.fn(),
    composerDockRef: { current: null }, composerDockInsets: null, activeTask: null, contextItems: [] },
  document: { documentAgent: { state: { run: null, results: {}, notice: null }, stop: vi.fn() }, canvasAgent: canvasAgent() },
  root: { currentUser: { id: 'account' }, routeState: { isLive: true }, voice: { status: {}, actions: {} },
    taskRuntimeState: { activeTaskConversationId: null, taskState: { scopeId: null, tasks: [], nextCursor: null } },
    harnessConversationStates: states, homeDraft: { seedPendingComposerDraft: vi.fn() }, storageHealth: 'ok' },
  shell: { navigate: vi.fn() },
  workspace: { workspaceTabs: { tabs: [tab, chat], activeId: 'chat' }, activeThread: { id: 'thread-a' }, hasWorkspaceSplit: false,
    primaryWorkspaceTab: null, splitWorkspaceTab: null, setWorkspaceTabs: vi.fn() },
  workspaceCommands: {},
  taskPanel: { hideComposer: false, composerRightInset: 0 }, askAbout: { items: [], remove: () => undefined, clear: () => undefined, add: () => undefined },
}) as never;

/** The console assembles the canvas composer once and hands it to the region as a port. */
function Region({ value }: { value: { conversation: Record<string, never> } }) {
  const canvasComposer = useConsoleCanvasComposer({
    promptCanvas: (value.conversation as { promptCanvas: never }).promptCanvas,
    contextItems: [], onRemoveContextItem: vi.fn(), onContextConsumed: vi.fn(),
    pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(), requestFocus: vi.fn(), postDraft: vi.fn(), saveDraft: vi.fn(async () => 'saved' as const),
  });
  return <ConsoleComposerRegion ports={{ ...value, canvasComposer } as never} />;
}

async function render(value: unknown): Promise<ConsoleComposerSurfaceProps['conversation']> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Region value={value as never} />));
  await act(async () => root.unmount());
  return (seen.props as ConsoleComposerSurfaceProps).conversation;
}

test('the focused Canvas is context only: it is no composer target, and the chat keeps its own working state', async () => {
  const conversation = await render(ports(tab, { s: 'working' }));
  expect(conversation.canvasContextTabId).toBe('canvas-a');
  expect(conversation).not.toHaveProperty('canvasTarget');
  expect(conversation.documentTarget).toBeNull();
  expect(conversation.isWorking).toBe(true);
  expect(conversation.activeConversationId).toBe('s');
});

test('with no Canvas selected there is no Canvas context', async () => {
  expect((await render(ports(null))).canvasContextTabId).toBeNull();
});

test('the pending draft request and its acknowledgement reach the dock composer unchanged', async () => {
  const value = ports(null) as unknown as { conversation: Record<string, unknown> };
  const draft = { id: 4, targetTabId: 'canvas-a', text: 'Generate an image here: ' };
  const draftHandled = vi.fn();
  Object.assign(value.conversation, { draftRequest: draft, onDraftRequestHandled: draftHandled });
  const conversation = await render(value);
  expect(conversation.draftRequest).toBe(draft);
  expect(conversation.onDraftRequestHandled).toBe(draftHandled);
});

const withOwner = (owner: unknown, promptDocument: unknown = null) => {
  const value = ports(null) as unknown as { conversation: Record<string, unknown> };
  Object.assign(value.conversation, { composerOwnerTab: owner, promptDocument });
  return value;
};

test('a chat the person is typing in gets its own Swarm switch, read from that chat', async () => {
  swarmApi.get.mockResolvedValue({ enabled: true });
  const conversation = await render(ports(null));
  expect(conversation.swarm).toBeDefined();
  expect(swarmApi.get).toHaveBeenCalledWith('s');
});

test('a new chat that does not exist yet still offers Swarm, held until the first message', async () => {
  const conversation = await render(withOwner(null));
  expect(conversation.swarm?.enabled).toBe(false);
});

test("an agent's own chat and a document request offer no Swarm switch", async () => {
  const delegated = { ...chat, delegation: { workerId: 'w', roleName: 'Builder' } };
  expect((await render(withOwner(delegated))).swarm).toBeUndefined();
  expect(swarmApi.get).not.toHaveBeenCalledWith('s');
  expect((await render(withOwner(chat, { tabId: 'doc' }))).swarm).toBeUndefined();
});
