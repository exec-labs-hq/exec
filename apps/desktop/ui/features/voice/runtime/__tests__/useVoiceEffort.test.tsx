// A spoken model or effort choice end to end through the hook: the agent the pill shows is the one
// changed, an agent's catalog is read on demand, and the effort lands in the store messages are sent from.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { currentModelEffort, setModelEffort } from '../../../conversations/model-effort-public.js';
import { TASKS_DESTINATION } from '../../model/destination.js';
import { publishEffectiveAgent } from '../voice-effective-agent.js';
import { useVoiceTools } from '../useVoiceTools.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({ handlers: new Map<string, (payload: never) => void>() }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: never) => void) => {
    native.handlers.set(name, handler);
    return vi.fn();
  }),
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceToolResult: vi.fn(async () => undefined) }));
vi.mock('../../../terminal/public.js', () => ({ useTerminalAgentCatalog: () => ({ items: [] }), launchableTerminalAgents: () => [], launchableSelectorTerminals: () => [] }));
vi.mock('../../../agents/public.js', () => ({
  formatHarnessName: (id: string) => id,
  useReadyHarnesses: () => ({
    items: [{ harnessId: 'claude-code', displayName: 'Claude Code', models: [], capabilities: { modelSelection: 'dynamic' } }],
  }),
}));

const ladder = ['low', 'medium', 'high', 'max'].map((id) => ({ id }));
const opus = { id: 'opus', displayName: 'Opus', isDefault: true, efforts: ladder, defaultEffort: 'medium' };
const teaching = { begin: vi.fn(async () => undefined), settled: vi.fn(async () => undefined), finish: vi.fn(async () => undefined) };
const loadModels = vi.fn(async () => [opus]);
const pickAgent = vi.fn();
let agentPick: { harnessId: string; modelId: string | null } | null = null;

function Probe(): null {
  useVoiceTools({
    destination: TASKS_DESTINATION, projects: [], agentPick, chooseDestination: vi.fn(), chooseAgent: vi.fn(),
    pickAgent, loadModels, teaching,
  } as never);
  return null;
}
let root: ReturnType<typeof createRoot>;
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); };
const call = async (callId: string, args: object): Promise<unknown> => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  native.handlers.get('voice:tool_call')?.({ callId, name: 'choose_agent', arguments: JSON.stringify(args) } as never);
  await settle();
  return vi.mocked(voiceToolResult).mock.calls.find(([id]) => id === callId)?.[1];
};

beforeEach(async () => {
  vi.clearAllMocks();
  native.handlers.clear();
  agentPick = null;
  window.localStorage.clear();
  setModelEffort('opus', 'medium');
  publishEffectiveAgent({ agent: { harnessId: 'claude-code', modelId: null }, fixed: false });
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
  await settle();
});
afterEach(async () => { await act(async () => { root.unmount(); }); publishEffectiveAgent({ agent: null, fixed: false }); });

// First on purpose: a remembered catalog is shared process-wide, so the unread state only exists once.
test('a catalog that cannot be read is answered, not left hanging', async () => {
  loadModels.mockRejectedValueOnce(new Error('offline'));
  expect(await call('c', { effort: 'high' })).toMatchObject({ ok: false, error: expect.stringMatching(/not known/) });
});

test('"set effort to max" reads the catalog on demand, then sets the shown model\'s effort', async () => {
  expect(await call('a', { effort: 'maximum' })).toMatchObject({ ok: true, agent: 'Claude Code', model: 'opus', effort: 'Max' });
  expect(loadModels).toHaveBeenCalledWith('claude-code');
  expect(currentModelEffort(opus as never)).toBe('max');
  expect(pickAgent).not.toHaveBeenCalled();
});

test('a spoken agent change outside a project goes through the same pick the pill uses', async () => {
  expect(await call('b', { agent: 'claude', model: 'opus', effort: 'low' })).toMatchObject({ ok: true, effort: 'Low' });
  expect(pickAgent).toHaveBeenCalledWith({ harnessId: 'claude-code', modelId: 'opus' });
  expect(currentModelEffort(opus as never)).toBe('low');
});

test('effort follows the actual Task model after choosing its current agent without naming a model', async () => {
  const deep = { ...opus, id: 'deep', isDefault: false };
  const { rememberHarnessModels } = await import('../../../conversations/harness-catalog-public.js');
  rememberHarnessModels('claude-code', [opus, deep] as never);
  agentPick = { harnessId: 'claude-code', modelId: null };
  publishEffectiveAgent({ agent: { harnessId: 'claude-code', modelId: 'deep' }, fixed: false });
  await act(async () => { root.render(<Probe />); });
  expect(await call('actual-model', { effort: 'high' })).toMatchObject({ ok: true, model: 'deep', effort: 'High' });
  expect(currentModelEffort(deep as never)).toBe('high');
  expect(pickAgent).not.toHaveBeenCalled();
});
