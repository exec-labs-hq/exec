import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AvailableHarness } from '../../../../entities/harness/model/inventory.js';
import type { CompanionPick, CompanionState } from '../../../../platform/tauri/companion.js';
import { AppTheme } from '../../../../components/AppTheme.js';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';
import type { AgentChoice } from '../../model/destination.js';
import { notifyPersonalIdentityChange } from '../../../tasks/personal-identity-public.js';

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_state: CompanionState | null) => undefined),
  choose: null as ((pick: CompanionPick) => void) | null,
  picked: vi.fn(), floating: true, canonicalChange: false,
}));
const agents: AvailableHarness[] = ['codex', 'copilot'].map(harnessId => ({
  harnessId, displayName: harnessId === 'codex' ? 'Codex' : 'Copilot', tier: 'A', detected: true,
  readiness: 'ready', adapterVersion: 'test', configuration: [],
  capabilities: { authentication: 'none', modelSelection: 'new_session', commandDiscovery: 'none', executableCommands: false,
    approvals: 'none', persistentSessions: true, interrupt: true, questions: false, pluginsOrExtensions: false,
    terminalAssistantContract: 'optional', nativeReconciliation: 'none' },
  models: [{ id: `${harnessId}-default`, displayName: `${harnessId} Default`, isDefault: true },
    { id: `${harnessId}-fast`, displayName: `${harnessId} Fast`, isDefault: false }],
}));
const bot = { conversationId: 'bot-a', scopeId: 'owned-bot-scope', title: 'Research partner',
  appearance: { preset: 'blue' as const, isDefault: false }, harnessId: 'codex', modelId: 'codex-default' };
let canonicalBot = bot;
vi.mock('../../../agents/public.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../agents/public.js')>(),
  useReadyHarnesses: () => ({ items: agents }), formatHarnessName: (id: string) => id, readLastChatAgent: () => null,
}));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalBotCreate: vi.fn(), harnessPersonalIdentityUpdate: vi.fn(),
  harnessPersonalIdentityGet: async () => ({ ok: true, identity: canonicalBot }),
  harnessPersonalDestinationPage: async () => ({ items: [bot], nextCursor: null }),
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: async () => null }));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync, onCompanionAction: async () => () => undefined,
  onCompanionChoose: async (fn: (pick: CompanionPick) => void) => { native.choose = fn; return () => undefined; },
}));
vi.mock('../../runtime/useVoiceDockMode.js', () => ({ useVoiceDockMode: () => ({
  docked: !native.floating, portalTarget: document.getElementById('bot-engine-dock'), handleOpenConsole: vi.fn(),
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks(); native.choose = null;
  native.canonicalChange = false; canonicalBot = bot;
  host = document.createElement('div'); host.id = 'bot-engine-dock'; document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

async function mount(mode: 'floating' | 'expanded' | 'collapsed') {
  native.floating = mode === 'floating';
  function Probe() {
    const [pick, setPick] = useState<AgentChoice | null>(null);
    const [expanded, setExpanded] = useState(mode !== 'collapsed');
    return <VoiceCallPillContainer accountId="account" sessionState="listening" muted={false}
      destination={{ kind: 'tasks', conversationId: bot.conversationId }} projects={[]} open={null} openChatAgent={null}
      agentPick={pick} tasksAgent={{ openTask: null, home: null }} lesson={null} sidebarOpen={expanded}
      onExpandSidebar={() => setExpanded(true)} onChooseDestination={vi.fn()}
      onChooseAgent={next => {
        native.picked(next);
        if (!native.canonicalChange) { setPick(next); return; }
        canonicalBot = { ...canonicalBot, harnessId: next.harnessId, modelId: next.modelId ?? 'codex-default' };
        notifyPersonalIdentityChange('account', bot.conversationId);
      }} loadModels={async () => []}
      onOpenConsole={vi.fn()} onStopLesson={vi.fn()} onMuteChange={vi.fn()} onEnd={vi.fn()} />;
  }
  await act(async () => root.render(<AppTheme><Probe /></AppTheme>));
  if (mode === 'collapsed') await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Expand sidebar"]')?.click());
}

test.each(['floating', 'expanded', 'collapsed'] as const)('%s bot controls offer real agent/model changes and display the selected engine', async mode => {
  await mount(mode);
  if (mode === 'floating') {
    const offer = native.sync.mock.lastCall?.[0];
    expect(offer?.agents?.map(item => item.id)).toEqual(['codex', 'copilot']);
    expect(offer?.models?.map(item => item.name)).toEqual(['Default model', 'codex Default', 'codex Fast']);
    await act(async () => native.choose?.({ kind: 'model', id: 'codex-fast' }));
    expect(native.picked).toHaveBeenLastCalledWith({ harnessId: 'codex', modelId: 'codex-fast' });
    expect(native.sync.mock.lastCall?.[0]?.model).toBe('codex-fast');
    await act(async () => native.choose?.({ kind: 'agent', id: 'copilot' }));
    expect(native.sync.mock.lastCall?.[0]?.agent?.harnessId).toBe('copilot');
  } else {
    const model = host.querySelector<HTMLButtonElement>('[data-testid="model-picker"]');
    expect(model).not.toBeNull();
    await act(async () => model?.click());
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')].find(item => item.textContent?.includes('codex Fast'));
    expect(option).toBeTruthy();
    await act(async () => option?.click());
    expect(native.picked).toHaveBeenLastCalledWith({ harnessId: 'codex', modelId: 'codex-fast' });
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('aria-label')).toContain('codex Fast');
  }
});

test('a confirmed native change refreshes the same bot without a speculative agent pick', async () => {
  native.canonicalChange = true;
  await mount('floating');
  await act(async () => native.choose?.({ kind: 'model', id: 'codex-fast' }));
  expect(native.sync.mock.lastCall?.[0]).toMatchObject({ selected: 'personal:bot-a', destination: 'Research partner',
    model: 'codex-fast', agent: { harnessId: 'codex', modelId: 'codex-fast' } });
});
