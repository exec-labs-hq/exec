// A focused Canvas never fences the chat: a session is prepared and a spoken message delivered as for any chat.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { VoiceTranscriptPayload } from '../../../../../platform/tauri/event-contract.js';
import { useConsoleComposerRuntime } from '../useConsoleComposerRuntime.js';

const ports = vi.hoisted(() => ({
  ensure: vi.fn(), submit: vi.fn(async () => undefined), voice: null as null | ((value: VoiceTranscriptPayload) => void),
}));
vi.mock('../../../../../features/conversations/public.js', () => ({
  useEnsureHarnessSession: () => ({ ensureHarnessSession: ports.ensure, startFreshHarnessSession: vi.fn() }),
  useSubmitHarnessText: () => ({ submitHarnessText: ports.submit }),
}));
vi.mock('../../../../../features/tasks/public.js', () => ({ useTaskHarnessSession: () => ({}) }));
vi.mock('../../../../../features/intelligent-ui/public.js', () => ({
  useLessonVoice: () => ({ teaching: { begin: async () => undefined, settled: async () => undefined, finish: async () => undefined }, progress: null, stop: () => undefined }),
}));
vi.mock('../../../../../features/voice/public.js', async () => ({
  ...(await import('../../../../../features/voice/runtime/useVoiceTranscriptDelivery.js')),
  isLiveVoiceState: () => false,
  useVoiceTools: () => undefined,
  projectOptions: () => [],
  useVoiceAdmission: () => async () => { throw new Error('not used here'); },
  useVoiceDestination: () => ({
    destination: { kind: 'tasks' }, agentPick: null, chooseAgent: () => undefined, chooseDestination: () => undefined,
  }),
}));
vi.mock('../../../../../platform/tauri/events.js', () => ({
  on: async (_name: string, listener: (value: VoiceTranscriptPayload) => void) => {
    ports.voice = listener;
    return () => { if (ports.voice === listener) ports.voice = null; };
  },
}));

const chat = { id: 'chat', kind: 'chat', title: 'Chat', sessionId: 'chat-session',
  threadId: 'thread', harnessId: 'codex', selectedModelId: null };
const canvas = { id: 'canvas', kind: 'canvas', title: 'Onboarding', projectId: 'cp_1', slug: 'onboarding', threadId: 'thread', pageId: null };
const ready = { binding: { sessionId: 'chat-session' }, models: [], commands: [] };
const request = { conversationId: 'chat-session', harnessId: 'codex', modelId: null };
let seen: ReturnType<typeof useConsoleComposerRuntime>;
let host: HTMLDivElement;
let root: Root;
const failure = vi.fn();

function Harness({ publishedCanvas = false }: { publishedCanvas?: boolean }) {
  seen = useConsoleComposerRuntime({
    conversation: { composerOwnerTab: chat, promptCanvas: publishedCanvas ? canvas : null,
      setComposerSendFailure: failure },
    root: { workspace: { repositories: [], threads: [] }, voice: { status: { sessionState: 'idle' } }, harnessReadyByConversation: { current: {} },
      taskRuntimeState: { taskState: { scopeId: null }, activeTaskConversationId: null },
      homeDraft: { startLoopDraft: vi.fn(), homeAgent: { harnessId: null, modelId: null } }, routeState: { isLive: true } },
    shell: { navigate: vi.fn() },
    workspace: { activeThread: { id: 'thread' }, workspaceTabs: { tabs: [chat, canvas], activeId: 'chat' } },
  } as never);
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ports.ensure.mockReset().mockResolvedValue(ready); ports.submit.mockClear(); failure.mockClear();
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
