import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsoleVoiceDestination } from '../useConsoleVoiceDestination.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const mocks = vi.hoisted(() => ({
  identity: vi.fn(),
}));

vi.mock('../../../../../features/agents/public.js', () => ({
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => ({ harnessId: 'codex', modelId: 'gpt-5' }),
  rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({
    items: [{
      harnessId: 'codex',
      displayName: 'Codex',
      capabilities: { modelSelection: 'new_session' },
      models: [{ id: 'gpt-5', displayName: 'GPT-5', isDefault: true }],
    }],
  }),
}));
vi.mock('../../../../../features/terminal/public.js', () => ({
  launchableTerminalAgents: () => [],
  useTerminalAgentCatalog: () => ({ items: [] }),
}));
vi.mock('../../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: mocks.identity,
  harnessPersonalIdentityUpdate: vi.fn(),
}));
vi.mock('../../../../../platform/tauri/voice-project-agent.js', () => ({
  voiceProjectAgentGet: vi.fn(async () => null),
}));

let host: HTMLDivElement;
let root: Root;

interface DestinationProbeState {
  admit: (text: string, note?: string) => Promise<{ sessionId: string | null; submit: () => Promise<void> } | null>;
  chooseDestination: (next: { kind: 'tasks'; conversationId?: string }) => void;
  setTaskVoiceContext: (next: { accountId: string; conversationId: string; text: string } | null) => void;
}
let current: DestinationProbeState;

const taskEnsureVoice = vi.fn(async (req: { conversationId: string | null; harnessId: string; modelId: string | null }) => ({
  binding: { sessionId: req.conversationId ?? 'created', harnessId: req.harnessId, modelId: req.modelId },
}));
const taskSubmit = vi.fn(async () => undefined);

function Harness({ accountId = 'acct-1' }: { accountId?: string }) {
  current = useConsoleVoiceDestination({
    conversation: {
      voiceOwnerTab: null,
      voiceOwnerWindowKey: null,
      activeTaskSnapshot: undefined,
      activeTaskReady: undefined,
    } as never,
    project: { ensure: vi.fn(), startInThread: vi.fn(), submit: vi.fn() },
    root: {
      currentUser: { id: accountId },
      routeState: { isLive: true },
      voice: { status: { sessionState: 'listening' } },
      workspace: { repositories: [], threads: [] },
      taskRuntimeState: {
        activeTaskConversationId: 'bot-b',
        taskState: {
          scopeId: 'personal-scope',
          tasks: [
            { conversationId: 'bot-default', purpose: 'personal', title: 'Default Bot', archivedAt: null },
            { conversationId: 'bot-b', purpose: 'personal', title: 'Editor Bot', archivedAt: null },
          ],
          nextCursor: null,
        },
      },
      homeDraft: { homeAgent: { harnessId: 'codex', modelId: 'gpt-5' }, setHomeAgent: vi.fn() },
    } as never,
    tasks: {
      ensure: vi.fn(),
      ensureVoice: taskEnsureVoice,
      submit: taskSubmit,
    },
    workspace: { activeRepository: null, activeThread: null } as never,
  });
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity.mockImplementation(async (conversationId: string) => ({
    ok: true,
    identity: {
      conversationId,
      scopeId: 'personal-scope',
      title: 'Editor Bot',
      harnessId: 'codex',
      modelId: 'gpt-5',
    },
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('spoken Bot Editor requests attach video_* context only for the matching Bot conversation', async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => {
    current.setTaskVoiceContext({
      accountId: 'acct-1',
      conversationId: 'bot-b',
      text: 'Video: Launch Video (project id video_1, draft).\nUse the video_* tools.',
    });
    current.chooseDestination({ kind: 'tasks', conversationId: 'bot-b' });
  });

  const admitted = await current.admit('Add a title card at the start.');
  expect(admitted?.sessionId).toBe('bot-b');
  await admitted!.submit();
  expect(taskSubmit).toHaveBeenCalledOnce();
  const [prompt, pasted, display] = taskSubmit.mock.calls[0] as unknown as [string, unknown[], string];
  expect(prompt).toContain('video_* tools');
  expect(prompt).toContain('Add a title card at the start.');
  expect(pasted).toEqual([]);
  expect(display).toBe('Add a title card at the start.');

  taskSubmit.mockClear();
  await act(async () => {
    current.chooseDestination({ kind: 'tasks', conversationId: 'bot-default' });
  });
  const other = await current.admit('Say hello.');
  await other!.submit();
  const [otherPrompt] = taskSubmit.mock.calls[0] as unknown as [string];
  expect(otherPrompt).not.toContain('video_* tools');
});
