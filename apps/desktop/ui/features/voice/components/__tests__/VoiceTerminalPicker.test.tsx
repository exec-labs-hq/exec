import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_value: unknown) => undefined), choose: null as null | ((pick: { kind: string; id: string }) => void),
  selected: vi.fn(), ended: vi.fn(), load: vi.fn(async (_id: string) => []),
  terminals: [] as Array<{ id: string; displayName: string; icon: string; readiness: string; enabled: boolean; acceptsLaunchPrompt: boolean }>,
  items: [{ harnessId: 'pi', displayName: 'Pi', models: [], capabilities: { modelSelection: 'none' } }],
}));
const terminal = { id: 'terminal:curated:antigravity', displayName: 'AGY', icon: 'antigravity', readiness: 'ready', enabled: true, acceptsLaunchPrompt: true };
const bot = { conversationId: 'bound-bot', scopeId: 'scope', title: 'Research partner', harnessId: 'pi', modelId: 'thinking',
  appearance: { preset: 'teal', isDefault: true } };
vi.mock('../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: native.terminals }),
  launchableTerminalAgents: (items: typeof terminal[]) => items.filter(item => item.enabled && item.readiness === 'ready'),
}));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: native.items }),
  formatHarnessName: (id: string) => id, readLastChatAgent: () => null,
}));
vi.mock('../../runtime/useVoiceDockMode.js', () => ({ useVoiceDockMode: () => ({ docked: false, portalTarget: null, handleOpenConsole: vi.fn() }) }));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: async () => null }));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../platform/tauri/harness/personal-identity.js')>(),
  harnessPersonalDestinationPage: async () => ({ items: [bot], nextCursor: null }),
  harnessPersonalIdentityGet: async () => ({ ok: true, identity: bot }),
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync, onCompanionAction: async () => () => undefined,
  onCompanionChoose: async (choose: typeof native.choose) => { native.choose = choose; return () => undefined; },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  native.items = [{ harnessId: 'pi', displayName: 'Pi', models: [], capabilities: { modelSelection: 'none' } }];
  native.sync.mockImplementation(async () => undefined);
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; vi.clearAllMocks(); });
async function show(selected = false, ready = true, task = false) {
  native.terminals = ready ? [terminal] : [];
  root ??= createRoot(document.createElement('div'));
  await act(async () => root!.render(<VoiceCallPillContainer
    accountId="account" sessionState="listening" muted={false}
    destination={selected ? { kind: 'project', repositoryId: 'r', repositoryName: 'Exec' }
      : task ? { kind: 'tasks', conversationId: bot.conversationId } : { kind: 'tasks' }}
    projects={[{ repositoryId: 'r', repositoryName: 'Exec', threadId: 't' }]} open={null} openChatAgent={null}
    agentPick={selected ? { kind: 'terminal', harnessId: terminal.id, modelId: null } : null}
    tasksAgent={{ openTask: null, home: { harnessId: 'pi', modelId: null } }} lesson={null}
    onChooseDestination={vi.fn()} onChooseAgent={native.selected} loadModels={native.load} onOpenConsole={vi.fn()}
    onStopLesson={vi.fn()} onMuteChange={vi.fn()} onEnd={native.ended}
  />));
  return native.sync.mock.lastCall?.[0] as { agents?: Array<{ id: string; name: string }>; agent?: { harnessId: string }; models?: unknown[]; effort?: string };
}

test('voice offers native terminal choices distinctly and requires a project without changing Tasks', async () => {
  const sent = await show();
  expect(sent.agents).toContainEqual({ id: terminal.id, name: 'AGY' });
  await act(async () => native.choose?.({ kind: 'agent', id: terminal.id }));
  expect(native.selected).toHaveBeenCalledWith({ kind: 'terminal', harnessId: terminal.id, modelId: null });
});

test('a selected terminal has its own identity and does not invent managed model choices', async () => {
  const sent = await show(true);
  expect(sent.agent?.harnessId).toBe(terminal.id);
  expect(sent.models).toBeUndefined();
  expect(native.load).not.toHaveBeenCalledWith(terminal.id);
});

test('an unavailable terminal can still be explicitly replaced by a ready chat agent', async () => {
  const sent = await show(true, false);
  // Native state requires a selected agent to belong to the offered list.
  expect(sent.agent).toBeUndefined();
  expect(sent.agents).toContainEqual({ id: 'pi', name: 'Pi' });
  await act(async () => native.choose?.({ kind: 'agent', id: 'pi' }));
  expect(native.selected).toHaveBeenCalledWith({ harnessId: 'pi', modelId: null });
});

test('a managed inventory refresh keeps a selected bot and its effort while terminal agents remain excluded', async () => {
  native.items[0]!.capabilities.modelSelection = 'dynamic';
  const managed = native.items[0]!;
  const { rememberHarnessModels } = await import('../../../conversations/harness-catalog-public.js');
  rememberHarnessModels('pi', [{ id: 'thinking', displayName: 'Thinking', isDefault: true, efforts: [{ id: 'high' }], defaultEffort: 'high' }]);
  // Enforce the native CompanionState::validate selected-agent membership rule at the sync boundary.
  native.sync.mockImplementation(async value => {
    const state = value as { agent?: { harnessId: string }; agents?: Array<{ id: string }> } | null;
    if (state?.agent && state.agents?.length && !state.agents.some(item => item.id === state.agent?.harnessId)) {
      throw new Error('Those choices are not valid.');
    }
  });
  await show(false, true, true);
  native.items = [];
  const refreshing = await show(false, true, true);
  expect(native.ended).not.toHaveBeenCalled();
  expect(refreshing.agent?.harnessId).toBe('pi');
  expect(refreshing.agents?.some(item => item.id === 'pi')).toBe(true);
  expect(refreshing.agents?.some(item => item.id === terminal.id)).toBe(false);
  expect(refreshing.effort).toBe('high');
  await act(async () => native.choose?.({ kind: 'agent', id: 'pi' }));
  expect(native.selected).not.toHaveBeenCalled();
  await act(async () => native.choose?.({ kind: 'agent', id: terminal.id }));
  expect(native.selected).not.toHaveBeenCalled();
  native.items = [managed];
  const recovered = await show(false, true, true);
  expect(recovered.agent?.harnessId).toBe('pi');
  expect(recovered.agents?.some(item => item.id === terminal.id)).not.toBe(true);
  expect(recovered.effort).toBe('high');
  expect(native.ended).not.toHaveBeenCalled();
});
