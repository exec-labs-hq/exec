// A focused Canvas never fences the chat: a session is prepared and a spoken message delivered as for any chat.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { VoiceTranscriptPayload } from '../../../../../platform/tauri/event-contract.js';
import { useConsoleComposerRuntime } from '../useConsoleComposerRuntime.js';

const ports = vi.hoisted(() => ({
  owner: null as unknown,
  ensure: vi.fn(),
  startInThread: vi.fn(),
  resume: vi.fn(),
  submit: vi.fn(async () => undefined),
  voice: null as null | ((value: VoiceTranscriptPayload) => void),
}));
vi.mock('../../../../../features/conversations/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../features/conversations/public.js')>();
  return {
    ...actual,
    useEnsureHarnessSession: (opts: { composerOwnerTab: unknown }) => {
      ports.owner = opts.composerOwnerTab;
      return { ensureHarnessSession: ports.ensure, startBackgroundChat: ports.startInThread, startFreshHarnessSession: vi.fn() };
    },
    useSubmitHarnessText: () => ({ submitHarnessText: ports.submit }),
  };
});
vi.mock('../../../../../features/intelligent-ui/public.js', () => ({
  useLessonVoice: () => ({ teaching: { begin: async () => undefined, settled: async () => undefined, finish: async () => undefined }, progress: null, stop: () => undefined }),
}));
vi.mock('../../../../../features/voice/public.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../../features/voice/public.js')>(),
  useVoiceTools: () => undefined,
}));
vi.mock('../../../../../platform/tauri/events.js', () => ({
  on: async (name: string, listener: (value: VoiceTranscriptPayload) => void) => {
    if (name !== 'voice:transcript') return () => undefined;
    ports.voice = listener;
    return () => { if (ports.voice === listener) ports.voice = null; };
  },
}));

const chat = { id: 'chat', kind: 'chat', title: 'Chat', sessionId: 'chat-session',
  threadId: 'thread', harnessId: 'codex', selectedModelId: null };
const canvas = { id: 'canvas', kind: 'canvas', title: 'Onboarding', projectId: 'cp_1', slug: 'onboarding', threadId: 'thread', pageId: null };
const repository = { id: 'repo', name: 'Project' };
const thread = { id: 'thread', repositoryId: repository.id, state: 'active', lastActive: 1 };
const ready = { binding: { sessionId: 'chat-session' }, models: [], commands: [] };
const request = { conversationId: 'chat-session', harnessId: 'codex', modelId: null };
let seen: ReturnType<typeof useConsoleComposerRuntime>;
let host: HTMLDivElement;
let root: Root;
const failure = vi.fn();

function Harness({
  publishedCanvas = false,
  voiceOwnerTab = chat,
  windowKey = null as string | null,
}: {
  publishedCanvas?: boolean;
  voiceOwnerTab?: typeof chat;
  windowKey?: string | null;
}) {
  seen = useConsoleComposerRuntime({
    conversation: { composerOwnerTab: chat, voiceOwnerTab, voiceOwnerWindowKey: windowKey, promptCanvas: publishedCanvas ? canvas : null,
      resumeManagedConversation: ports.resume, setComposerSendFailure: failure },
    root: { currentUser: { id: 'account' }, workspace: { repositories: [repository], threads: [thread] },
      voice: { status: { sessionState: 'idle' } }, harnessReadyByConversation: { current: {} },
      taskRuntimeState: { taskState: { scopeId: null, tasks: [], nextCursor: null }, activeTaskConversationId: null },
      homeDraft: { startLoopDraft: vi.fn(), homeAgent: { harnessId: null, modelId: null } }, routeState: { isLive: true } },
    shell: { navigate: vi.fn() },
    workspace: { activeThread: thread, activeRepository: repository, workspaceTabs: { tabs: [chat, canvas], activeId: 'chat' } },
  } as never);
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ports.ensure.mockReset().mockResolvedValue(ready);
  ports.startInThread.mockReset().mockResolvedValue({ binding: { sessionId: 'new-in-b' } });
  ports.resume.mockReset().mockResolvedValue({ binding: { sessionId: 'win-session' } });
  ports.submit.mockClear(); failure.mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a chat session is prepared while a Canvas is focused', async () => {
  await act(async () => root.render(<Harness publishedCanvas />));
  await expect(seen.ensureHarnessSession(request)).resolves.toBe(ready);
  expect(ports.ensure).toHaveBeenCalledWith(request);
});

test('voice reaches the chat while a Canvas is focused', async () => {
  await act(async () => root.render(<Harness publishedCanvas />));
  expect(seen.voiceDestination.open).toEqual({ repositoryId: repository.id, repositoryName: repository.name, hasChat: true });
  await act(async () => ports.voice?.({ messageId: 'voice-1', text: 'Change the heading.' } as VoiceTranscriptPayload));
  expect(ports.ensure).toHaveBeenCalledWith(request);
  expect(ports.submit).toHaveBeenCalledWith('Change the heading.', [], 'Change the heading.', ready);
  expect(failure).not.toHaveBeenCalled();
});

test('an ordinary chat retains its existing voice delivery', async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => ports.voice?.({ messageId: 'voice-3', text: 'Continue the task.' } as VoiceTranscriptPayload));
  expect(ports.ensure).toHaveBeenCalledWith(request);
  expect(ports.submit).toHaveBeenCalledWith('Continue the task.', [], 'Continue the task.', ready);
});

test('a focused chat window leaves the console composer bound to its own chat and resolves voice against the window thread', async () => {
  const windowChat = { id: 'win', kind: 'chat', title: 'Win', sessionId: 'win-session', threadId: 'thread-b', harnessId: 'claude_code', selectedModelId: null };
  await act(async () => root.render(<Harness voiceOwnerTab={windowChat} windowKey="tab-aaaaaaaaaaaa" />));
  expect(ports.owner).toBe(chat);
  await act(async () => ports.voice?.({ messageId: 'voice-win', text: 'In the window.' } as VoiceTranscriptPayload));
  expect(ports.resume).toHaveBeenCalledWith('win-session');
  expect(ports.ensure).not.toHaveBeenCalled();
});
