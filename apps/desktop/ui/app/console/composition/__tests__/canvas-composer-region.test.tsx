import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { ConsoleComposerSurfaceProps } from '../ConsoleComposerSurface.js';
import { ConsoleComposerRegion } from '../ConsoleComposerRegion.js';
import { selectEditorChat } from '../model/editor-chat.js';
import type { ConsoleCompositionPorts } from '../model/ports.js';
import { useConsoleCanvasComposer } from '../runtime/useConsoleCanvasComposer.js';

const seen = vi.hoisted(() => ({ props: null as unknown, publish: vi.fn() }));
vi.mock('../../../../platform/tauri/studio/projects.js', async (load) => ({
  ...await load<Record<string, unknown>>(), studioProjectPublishDraft: seen.publish,
}));
vi.mock('../ConsoleComposerSurface.js', () => ({
  ConsoleComposerSurface: (props: unknown) => { seen.props = props; return null; },
}));

const swarmApi = vi.hoisted(() => ({ get: vi.fn(async () => ({ enabled: false })), set: vi.fn() }));
vi.mock('../../../../features/orchestration/api/swarm.js', () => ({
  orchestrationGetSwarm: swarmApi.get, orchestrationSetSwarm: swarmApi.set,
}));

const tab = { id: 'canvas-a', kind: 'canvas' as const, threadId: 'thread-a', projectId: 'cp_1', slug: 'a', title: 'Sunrise', pageId: null };
const chat = { id: 'chat', kind: 'chat' as const, threadId: 'thread-a', sessionId: 's', harnessId: 'codex', selectedModelId: 'm', title: 'Chat' };
const canvasAgent = () => ({
  state: { run: null, results: {}, notice: null }, start: vi.fn(() => true), stop: vi.fn(), respond: vi.fn(),
  undoRun: vi.fn(), reclaim: vi.fn(), dismissNotice: vi.fn(), settleForThreads: vi.fn(), settleForTab: vi.fn(),
});
const promptDestination: ConsoleCompositionPorts['composer']['promptDestination'] = {
  workspaceSelector: vi.fn(() => null),
  handoff: undefined,
  created: vi.fn(),
  home: { kind: 'loading' },
  sendToBot: vi.fn(),
};
const ports = (promptCanvas: unknown, states: Record<string, string> = {}) => ({
  composer: { promptDestination, voiceDestination: { selectionRevision: 0 }, taskComposerRuntime: {}, ensureHarnessSession: vi.fn(), submitHarnessText: vi.fn() },
  conversation: { promptDocument: null, promptCanvas, composerOwnerTab: chat, activateWorkspaceTab: vi.fn(),
    composerDockRef: { current: null }, composerDockInsets: null, activeTask: null, contextItems: [] },
  document: { documentAgent: { state: { run: null, results: {}, notice: null }, stop: vi.fn() }, canvasAgent: canvasAgent() },
  root: { currentUser: { id: 'account' }, routeState: { isLive: true }, voice: { status: {}, actions: {} },
    taskRuntimeState: { activeTaskConversationId: null, taskState: { loaded: true, tasks: [], nextCursor: null } },
    harnessConversationStates: states, homeDraft: { seedPendingComposerDraft: vi.fn() }, storageHealth: 'ok' },
  shell: { navigate: vi.fn(), recordThreadUse: vi.fn() },
  workspace: { workspaceTabs: { tabs: [tab, chat], activeId: 'chat' }, activeThread: { id: 'thread-a' }, hasWorkspaceSplit: false,
    primaryWorkspaceTab: null, splitWorkspaceTab: null, setWorkspaceTabs: vi.fn() },
  workspaceCommands: {},
  taskPanel: { hideComposer: false, composerRightInset: 0 }, askAbout: { items: [], remove: () => undefined, clear: () => undefined, add: () => undefined },
}) as never;

/** The console assembles the canvas composer once and hands it to the region as a port. */
function Region({ value, editorChat }: { value: { conversation: Record<string, never> }; editorChat?: ReturnType<typeof selectEditorChat> }) {
  const canvasComposer = useConsoleCanvasComposer({
    promptCanvas: (value.conversation as { promptCanvas: never }).promptCanvas,
    contextItems: [], onRemoveContextItem: vi.fn(), onContextConsumed: vi.fn(),
    pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(), requestFocus: vi.fn(), postDraft: vi.fn(),
  });
  return <ConsoleComposerRegion ports={{ ...value, canvasComposer } as never} editorChat={editorChat} />;
}

async function render(value: unknown, editorChat?: ReturnType<typeof selectEditorChat>): Promise<ConsoleComposerSurfaceProps['conversation']> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Region value={value as never} editorChat={editorChat} />));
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

test('managed Project send reaches chat without publishing its private Canvas', async () => {
  seen.publish.mockClear();
  const value = ports({ ...tab, draft: true }) as unknown as { composer: { submitHarnessText: ReturnType<typeof vi.fn> } };
  const conversation = await render(value);
  const ready = { binding: { threadId: 'thread-a' } } as Parameters<typeof conversation.onSubmitText>[3];
  await conversation.onSubmitText('Draw the flow', [], 'Draw the flow', ready, null);
  expect(value.composer.submitHarnessText).toHaveBeenCalledExactlyOnceWith('Draw the flow', [], 'Draw the flow', ready, null);
  expect(conversation.contextItems?.[0]?.text).toContain('canvas id cp_1');
  expect(seen.publish).not.toHaveBeenCalled();
});

test('the Bot composer receives Canvas context only for the current account and conversation', async () => {
  const value = ports(null) as unknown as {
    taskPanel: { canvas?: { accountId: string; conversationId: string; projectId: string; title: string; draft: boolean } };
    root: { taskRuntimeState: { activeTaskConversationId: string }; currentUser: { id: string } };
  };
  value.taskPanel.canvas = { accountId: 'account', conversationId: 'bot-a', projectId: 'cp_a', title: 'Bot board', draft: true };
  value.root.taskRuntimeState.activeTaskConversationId = 'bot-a';
  const context = () => (seen.props as ConsoleComposerSurfaceProps).task.runtime.contextItems;
  await render(value);
  expect(context()?.[0]?.text).toContain('canvas id cp_a');
  value.root.taskRuntimeState.activeTaskConversationId = 'bot-b';
  await render(value);
  expect(context()).toHaveLength(0);
  value.root.taskRuntimeState.activeTaskConversationId = 'bot-a';
  value.root.currentUser.id = 'other-account';
  await render(value);
  expect(context()).toHaveLength(0);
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

const editor = { ...tab, id: 'video-tab', projectId: 'cp_video', title: 'Cloud Study', surface: 'editor' as const };
const editorChatWith = (primary: typeof chat & { detachedWindow?: string } = chat) => selectEditorChat({
  hasWorkspaceSplit: true, activeWorkspaceTab: primary,
  primaryWorkspaceTab: primary, splitWorkspaceTab: editor,
});

test('an attached workspace chat shares the editor presentation and detached chats are excluded', () => {
  expect(editorChatWith()).toEqual({ editor, chat });
  expect(editorChatWith({ ...chat, detachedWindow: 'window' })).toBeNull();
  expect(editorChatWith({ ...chat, threadId: 'somewhere-else' })).toBeNull();
});

test('the editor composer carries the synced project context and discards a stale Canvas context', async () => {
  const value = ports(editor) as unknown as {
    conversation: Record<string, unknown>;
    render: ConsoleCompositionPorts['render'];
  };
  const pinCanvas = vi.fn();
  const renderWorkspaceTabContent = vi.fn(() => <div>Agent transcript</div>);
  Object.assign(value.conversation, { canvasPromptEnabled: true, pinCanvas });
  Object.assign(value, { render: { renderWorkspaceTabContent } });

  const bound = await render(value, editorChatWith());
  expect(bound.activeConversationId).toBe(chat.sessionId);
  expect(bound.canvasContextTabId).toBe(editor.id);
  expect(bound.contextItems?.[0]?.text).toContain('project id cp_video');

  const open = (seen.props as ConsoleComposerSurfaceProps).editorChat;
  expect(open?.synced).toBe(true);
  open?.synchronize?.();
  open?.renderTranscript?.();
  expect(pinCanvas).toHaveBeenCalledExactlyOnceWith(editor.id);
  expect(renderWorkspaceTabContent).toHaveBeenCalledExactlyOnceWith(chat, { editor });

  value.conversation.promptCanvas = tab;
  const stale = await render(value, editorChatWith());
  expect(stale.canvasContextTabId).toBeNull();
  expect(stale.contextItems).toEqual([]);
  expect((seen.props as ConsoleComposerSurfaceProps).editorChat?.synced).toBe(false);
});

test('clicking the Bot Editor mic button routes Voice to activeTaskConversationId with the video_* context', async () => {
  const chooseDestination = vi.fn();
  const setTaskVoiceContext = vi.fn();
  const toggle = vi.fn(async () => undefined);
  const value = ports(null) as unknown as {
    composer: {
      voiceDestination: {
        selectionRevision: number;
        chooseDestination: typeof chooseDestination;
        setTaskVoiceContext: typeof setTaskVoiceContext;
      };
      taskComposerRuntime: { activeTaskPurpose?: 'personal' };
    };
    taskPanel: {
      canvas?: { accountId: string; conversationId: string; projectId: string; title: string; draft: boolean; surface?: 'editor' };
    };
    root: {
      voiceInputEnabled: boolean;
      voice: { status: { live: boolean }; actions: { toggle: typeof toggle } };
      taskRuntimeState: { activeTaskConversationId: string };
      currentUser: { id: string };
    };
  };
  value.root.voiceInputEnabled = true;
  value.root.voice = { status: { live: false }, actions: { toggle } };
  value.root.taskRuntimeState.activeTaskConversationId = 'bot-active';
  value.composer.taskComposerRuntime = { activeTaskPurpose: 'personal' };
  value.composer.voiceDestination = { selectionRevision: 0, chooseDestination, setTaskVoiceContext };
  value.taskPanel.canvas = {
    accountId: 'account',
    conversationId: 'bot-active',
    projectId: 'video_bot_1',
    title: 'Launch Video',
    draft: true,
    surface: 'editor',
  };

  const root = createRoot(document.createElement('div'));
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  await act(async () => root.render(<Region value={value as never} />));
  const surface = seen.props as ConsoleComposerSurfaceProps;
  expect(setTaskVoiceContext).toHaveBeenLastCalledWith({
    accountId: 'account',
    conversationId: 'bot-active',
    text: expect.stringContaining('video_*'),
  });

  surface.task.runtime.voice?.onToggle();
  expect(chooseDestination).toHaveBeenCalledExactlyOnceWith({ kind: 'tasks', conversationId: 'bot-active' });
  expect(toggle).toHaveBeenCalledOnce();

  await act(async () => root.unmount());
  expect(setTaskVoiceContext).toHaveBeenLastCalledWith(null);
});
