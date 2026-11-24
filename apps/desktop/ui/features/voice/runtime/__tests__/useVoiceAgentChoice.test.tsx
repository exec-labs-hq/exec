// choose_agent through the real voice:tool_call path while the native agent change is still pending.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { currentModelEffort, setModelEffort } from '../../../conversations/model-effort-public.js';
import { TASKS_DESTINATION, type VoiceDestination } from '../../model/destination.js';
import { publishEffectiveAgent } from '../voice-effective-agent.js';
import { useVoiceTools } from '../useVoiceTools.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({ handlers: new Map<string, (payload: never) => void>() }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: never) => void) => { native.handlers.set(name, handler); return vi.fn(); }),
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceToolResult: vi.fn(async () => undefined) }));
vi.mock('../../../terminal/public.js', () => ({ useTerminalAgentCatalog: () => ({ items: [] }), launchableTerminalAgents: () => [], launchableSelectorTerminals: () => [] }));
vi.mock('../../../agents/public.js', () => ({
  formatHarnessName: (id: string) => id,
  useReadyHarnesses: () => ({
    items: [{ harnessId: 'claude-code', displayName: 'Claude Code', models: [], capabilities: { modelSelection: 'dynamic' } }],
  }),
}));

const opus = { id: 'opus', displayName: 'Opus', isDefault: true, efforts: ['low', 'medium', 'high'].map((id) => ({ id })), defaultEffort: 'medium' };
const loadModels = vi.fn(async () => [opus]);
let pickAgent: (agent: unknown) => void | Promise<void>;
let props: { accountId: string | null; selectionRevision: number; callLive?: boolean; callSessionId?: string; destination: VoiceDestination };
let root: ReturnType<typeof createRoot>;

function Probe(): null {
  useVoiceTools({
    ...props, projects: [], agentPick: null, chooseDestination: vi.fn(), chooseAgent: vi.fn(),
    pickAgent: (agent: never) => pickAgent(agent), loadModels,
  } as never);
  return null;
}
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); };
const results = async () => (await import('../../../../platform/tauri/voice.js')).voiceToolResult as ReturnType<typeof vi.fn>;
const send = async (callId: string): Promise<void> => {
  native.handlers.get('voice:tool_call')?.({
    callId, name: 'choose_agent', arguments: JSON.stringify({ agent: 'claude', model: 'opus', effort: 'high' }),
  } as never);
  await settle();
};
const answer = async (callId: string): Promise<unknown> => (await results()).mock.calls.find(([id]) => id === callId)?.[1];
const rerender = async (next: Partial<typeof props>): Promise<void> => {
  props = { ...props, ...next };
  await act(async () => { root.render(<Probe />); });
};

beforeEach(async () => {
  vi.clearAllMocks();
  native.handlers.clear();
  setModelEffort('opus', 'medium');
  publishEffectiveAgent({ agent: { harnessId: 'claude-code', modelId: null }, fixed: false });
  props = { accountId: 'a', selectionRevision: 1, callSessionId: 's1', destination: TASKS_DESTINATION };
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
  await settle();
});
afterEach(async () => { await act(async () => { root.unmount(); }); publishEffectiveAgent({ agent: null, fixed: false }); });

test('no acknowledgement and no effort until the native change resolves', async () => {
  let finish!: () => void;
  pickAgent = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  await send('p');
  expect(pickAgent).toHaveBeenCalledWith({ harnessId: 'claude-code', modelId: 'opus' });
  expect(await answer('p')).toBeUndefined();
  expect(currentModelEffort(opus as never)).toBe('medium');
  finish();
  await settle();
  expect(await answer('p')).toMatchObject({ ok: true, agent: 'Claude Code', model: 'opus', effort: 'High' });
  expect(currentModelEffort(opus as never)).toBe('high');
});

test('a failed native change answers ok false and leaves the effort alone', async () => {
  pickAgent = vi.fn(async () => { throw new Error('busy'); });
  await send('f');
  expect(await answer('f')).toEqual({ ok: false, error: expect.stringMatching(/Couldn't change the agent/) });
  expect(currentModelEffort(opus as never)).toBe('medium');
});

test.each([
  ['account', { accountId: 'b' }],
  ['selection', { selectionRevision: 2 }],
  ['destination', { destination: { kind: 'tasks', conversationId: 'other' } as VoiceDestination }],
])('a change that finishes after the %s moved on is not acknowledged or applied', async (_label, next) => {
  let finish!: () => void;
  pickAgent = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  await send('s');
  await rerender(next);
  finish();
  await settle();
  // An account change ends the call's generation, so its old outcome is dropped rather than reported.
  const output = await answer('s');
  if (_label === 'account') expect(output).toBeUndefined();
  else expect(output).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
  expect(currentModelEffort(opus as never)).toBe('medium');
});

test('a repeated delivery of one call selects once', async () => {
  pickAgent = vi.fn(async () => undefined);
  await send('d');
  await send('d');
  expect(pickAgent).toHaveBeenCalledTimes(1);
});

test('an idle call never changes the agent', async () => {
  pickAgent = vi.fn(async () => undefined);
  await rerender({ callLive: false });
  await send('idle');
  expect(pickAgent).not.toHaveBeenCalled();
  expect(await answer('idle')).toBeUndefined();
  expect(currentModelEffort(opus as never)).toBe('medium');
});

test('admission is capped, repeats of admitted ids still reuse their outcome', async () => {
  pickAgent = vi.fn(async () => undefined);
  for (let i = 0; i < 128; i += 1) await send(`n${i}`);
  expect(pickAgent).toHaveBeenCalledTimes(128);
  await send('over');
  expect(pickAgent).toHaveBeenCalledTimes(128);
  expect(await answer('over')).toEqual({ ok: false, error: expect.stringMatching(/too many agent changes/) });
  await send('n0');
  expect(pickAgent).toHaveBeenCalledTimes(128);
});

test('an identical destination rebuilt as a new object while pending still succeeds and commits effort', async () => {
  let finish!: () => void;
  pickAgent = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  await send('same');
  await rerender({ destination: { kind: 'tasks' } });
  finish();
  await settle();
  expect(await answer('same')).toMatchObject({ ok: true, effort: 'High' });
  expect(currentModelEffort(opus as never)).toBe('high');
});

test('a new call session mid-flight is not acknowledged and writes no effort', async () => {
  let finish!: () => void;
  pickAgent = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  await send('old');
  await rerender({ callLive: false });
  await rerender({ callLive: true, callSessionId: 's2' });
  finish();
  await settle();
  expect(await answer('old')).toBeUndefined();
  expect(currentModelEffort(opus as never)).toBe('medium');
});

test('the admission budget starts over on a new call', async () => {
  pickAgent = vi.fn(async () => undefined);
  for (let i = 0; i < 128; i += 1) await send(`n${i}`);
  await rerender({ callSessionId: 's2' });
  await send('fresh');
  expect(pickAgent).toHaveBeenCalledTimes(129);
  expect(await answer('fresh')).toMatchObject({ ok: true });
});
