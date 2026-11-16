import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { TASKS_DESTINATION } from '../../model/destination.js';
import { useVoiceTools, type UseVoiceToolsOptions } from '../useVoiceTools.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  handlers: new Map<string, (payload: never) => void>(),
  stops: [] as Array<ReturnType<typeof vi.fn>>,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: never) => void) => {
    native.handlers.set(name, handler);
    const stop = vi.fn(() => { native.handlers.delete(name); });
    native.stops.push(stop);
    return stop;
  }),
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceToolResult: vi.fn(async () => undefined) }));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: [] }),
  formatHarnessName: (id: string) => id,
}));

vi.mock('../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: [{ id: 'terminal:curated:antigravity', displayName: 'AGY' }] }),
  launchableTerminalAgents: (items: unknown[]) => items,
}));

const screens = {
  showRoute: vi.fn(async (_route: string) => undefined),
  showLatestTask: vi.fn(() => true),
  stopRequest: vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true, stopped: 'run the tests', stillRunning: 0 })),
  steerRequest: vi.fn(async (_idea: string): Promise<Record<string, unknown>> => ({ ok: true, passedTo: 'run the tests' })),
};
const options = (): UseVoiceToolsOptions => ({
  destination: TASKS_DESTINATION,
  projects: [],
  agentPick: null,
  chooseDestination: vi.fn(),
  chooseAgent: vi.fn(),
  pickAgent: vi.fn(),
  loadModels: vi.fn(async () => []),
  showRoute: screens.showRoute,
  showLatestTask: screens.showLatestTask,
  stopRequest: screens.stopRequest,
  steerRequest: screens.steerRequest,
});
const emit = (name: string, payload: unknown): void => native.handlers.get(name)?.(payload as never);
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); };

function Probe(): null {
  useVoiceTools(options());
  return null;
}
let root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.clearAllMocks(); native.handlers.clear(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); });
const mount = async (): Promise<void> => {
  await act(async () => { root.render(<Probe />); });
  await settle();
};

test('spoken options and selection include native terminal agents with a distinct terminal identity', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  const chooseAgent = vi.fn();
  function TerminalProbe() {
    useVoiceTools({ ...options(), destination: { kind: 'project', repositoryId: 'r', repositoryName: 'Exec' }, chooseAgent });
    return null;
  }
  await act(async () => root.render(<TerminalProbe />));
  await settle();
  emit('voice:tool_call', { callId: 'list', name: 'list_options', arguments: '{}' });
  expect(voiceToolResult).toHaveBeenCalledWith('list', expect.objectContaining({ agents: [{ name: 'AGY (Terminal)', models: [] }] }));
  emit('voice:tool_call', { callId: 'pick', name: 'choose_agent', arguments: '{"agent":"AGY"}' });
  expect(chooseAgent).toHaveBeenCalledWith({ kind: 'terminal', harnessId: 'terminal:curated:antigravity', modelId: null }, 'r');
});

test('open shows a named screen and answers with what it shows', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount();
  emit('voice:tool_call', { callId: 'o1', name: 'open', arguments: '{"screen":"voice_settings"}' });
  await settle();
  expect(screens.showRoute).toHaveBeenCalledWith('voice');
  expect(voiceToolResult).toHaveBeenCalledWith('o1', { ok: true, shows: 'voice settings' });
});

test('open says so when the screen cannot be shown or there is no task yet', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount();
  screens.showRoute.mockRejectedValueOnce(new Error('gone'));
  emit('voice:tool_call', { callId: 'o2', name: 'open', arguments: '{"screen":"loops"}' });
  screens.showLatestTask.mockReturnValueOnce(false);
  emit('voice:tool_call', { callId: 'o3', name: 'open', arguments: '{"screen":"latest_task"}' });
  await settle();
  expect(voiceToolResult).toHaveBeenCalledWith('o2', { ok: false, error: "Couldn't open that right now. Try again." });
  expect(voiceToolResult).toHaveBeenCalledWith('o3', expect.objectContaining({ ok: false }));
});

test('stop_task answers with what the stop reported', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount();
  emit('voice:tool_call', { callId: 's1', name: 'stop_task', arguments: '{}' });
  await settle();
  expect(screens.stopRequest).toHaveBeenCalledTimes(1);
  expect(voiceToolResult).toHaveBeenCalledWith('s1', { ok: true, stopped: 'run the tests', stillRunning: 0 });
});

test('steer_task passes the idea on and answers with what that reported', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount();
  emit('voice:tool_call', { callId: 't1', name: 'steer_task', arguments: '{"idea":"  focus on login  "}' });
  await settle();
  expect(screens.steerRequest).toHaveBeenCalledWith('focus on login');
  expect(voiceToolResult).toHaveBeenCalledWith('t1', { ok: true, passedTo: 'run the tests' });
});

test('steer_task with no idea asks for one instead of sending nothing to the agent', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount();
  for (const [callId, args] of [['t2', '{}'], ['t3', '{"idea":"   "}'], ['t4', '{"idea":7}'], ['t5', 'not json']] as const) {
    emit('voice:tool_call', { callId, name: 'steer_task', arguments: args });
  }
  await settle();
  expect(screens.steerRequest).not.toHaveBeenCalled();
  for (const callId of ['t2', 't3', 't4', 't5']) {
    expect(voiceToolResult).toHaveBeenCalledWith(callId, expect.objectContaining({ ok: false }));
  }
});
