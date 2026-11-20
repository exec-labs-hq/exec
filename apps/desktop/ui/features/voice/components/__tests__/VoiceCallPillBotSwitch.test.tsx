import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';
import type { PersonalBotIdentityResult } from '../../../../platform/tauri/harness/personal-identity.js';
import type { VoiceDestination } from '../../model/destination.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const codex = {
  harnessId: 'codex',
  displayName: 'Codex',
  capabilities: { modelSelection: 'new_session' },
  models: [{ id: 'gpt-5', displayName: 'GPT-5' }],
};

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_value: { destination?: string } | null) => undefined),
  personal: vi.fn(async (_id: string): Promise<PersonalBotIdentityResult> => ({ ok: false, code: 'unavailable' })),
  personalPage: vi.fn(async () => ({ items: [] as unknown[], nextCursor: null as string | null })),
}));

vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: [codex] }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => null,
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync,
  onCompanionAction: async () => () => undefined,
  onCompanionChoose: async () => () => undefined,
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: async () => null }));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalBotCreate: vi.fn(),
  harnessPersonalIdentityGet: native.personal,
  harnessPersonalIdentityUpdate: vi.fn(),
  harnessPersonalDestinationPage: native.personalPage,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

async function show(destination: VoiceDestination): Promise<void> {
  await act(async () => {
    root.render(<VoiceCallPillContainer
      accountId="account" sessionState="listening" muted={false} destination={destination}
      projects={[{ repositoryId: 'r', repositoryName: 'vox', threadId: 't1' }]}
      onChooseDestination={vi.fn()} onChooseAgent={vi.fn()} loadModels={vi.fn(async () => [])} onOpenConsole={vi.fn()}
      open={null} openChatAgent={null} agentPick={null} tasksAgent={{ openTask: null, home: null }} lesson={null}
      onStopLesson={() => undefined} onMuteChange={() => undefined} onEnd={() => undefined}
    />);
  });
}

test('switching between loaded personal bots keeps destination choices without flashing Loading bot', async () => {
  const botA = { conversationId: 'a', scopeId: 'personal', title: 'Research', description: '',
    appearance: { preset: 'coral' as const, isDefault: false }, harnessId: 'codex', modelId: 'gpt-5' };
  const botB = { conversationId: 'b', scopeId: 'personal', title: 'Design', description: '',
    appearance: { preset: 'mint' as const, isDefault: false }, harnessId: 'codex', modelId: 'gpt-5' };
  native.personalPage.mockResolvedValue({ items: [botA, botB], nextCursor: null });
  const pendingB = Promise.withResolvers<PersonalBotIdentityResult>();
  native.personal
    .mockResolvedValueOnce({ ok: true, identity: botA })
    .mockImplementationOnce(() => pendingB.promise);
  await show({ kind: 'tasks', conversationId: 'a' });
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({ destination: 'Research', selected: 'personal:a' }));
  native.sync.mockClear();
  await show({ kind: 'tasks', conversationId: 'b' });
  const destinations = native.sync.mock.calls.map(([arg]) => arg?.destination);
  expect(destinations).not.toContain('Loading bot');
  expect(native.sync).toHaveBeenLastCalledWith(expect.objectContaining({
    destination: 'Design',
    selected: 'personal:b',
    choices: expect.arrayContaining([
      expect.objectContaining({ id: 'personal:a', name: 'Research' }),
      expect.objectContaining({ id: 'personal:b', name: 'Design' }),
    ]),
  }));
  await act(async () => { pendingB.resolve({ ok: true, identity: botB }); });
});
