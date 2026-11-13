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
vi.mock('../../../../platform/tauri/teach.js', () => ({
  teachSubmitStep: vi.fn(async () => 0),
  teachFinish: vi.fn(async () => 1),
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

const teaching = {
  begin: vi.fn(async () => undefined),
  settled: vi.fn(async () => undefined),
  finish: vi.fn(async () => undefined),
};
const screens = {
  showRoute: vi.fn(async (_route: string) => undefined),
  showLatestTask: vi.fn(() => true),
  stopRequest: vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true, stopped: 'run the tests', stillRunning: 0 })),
};
const options = (owner: string | null): UseVoiceToolsOptions => ({
  destination: TASKS_DESTINATION,
  projects: [],
  agentPick: null,
  chooseDestination: vi.fn(),
  chooseAgent: vi.fn(),
  pickAgent: vi.fn(),
  loadModels: vi.fn(async () => []),
  teaching,
  ownerConversationId: owner,
  showRoute: screens.showRoute,
  showLatestTask: screens.showLatestTask,
  stopRequest: screens.stopRequest,
});
const emit = (name: string, payload: unknown): void => native.handlers.get(name)?.(payload as never);
const step = JSON.stringify({ id: 'a', say: 'x', anchor: { type: 'board' }, ops: [] });
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); };

function Probe({ owner }: { owner: string | null }): null {
  useVoiceTools(options(owner));
  return null;
}
let root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.clearAllMocks(); native.handlers.clear(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); });
const mount = async (owner: string | null): Promise<void> => {
  await act(async () => { root.render(<Probe owner={owner} />); });
  await settle();
};

test('the owner when the first step arrives is forwarded to the grant', async () => {
  await mount('conv-1');
  emit('voice:lesson_step', { callId: 'c1', title: null, step });
  await settle();
  await mount('conv-2');
  emit('voice:lesson_step', { callId: 'c1', title: null, step });
  await settle();
  expect(teaching.begin).toHaveBeenCalledWith('voice-lesson:c1', 'conv-1');
});

test('a native abort closes the grant', async () => {
  await mount(null);
  emit('voice:lesson_step', { callId: 'c1', title: null, step });
  await settle();
  emit('voice:lesson_aborted', { callId: 'c1' });
  await settle();
  expect(teaching.finish).toHaveBeenCalledWith('voice-lesson:c1');
});

test('unmounting closes the grant of a lesson in progress', async () => {
  await mount(null);
  emit('voice:lesson_step', { callId: 'c1', title: null, step });
  await settle();
  await act(async () => { root.unmount(); });
  expect(teaching.finish).toHaveBeenCalledWith('voice-lesson:c1');
  root = createRoot(document.createElement('div'));
});

test('a lesson finishing after unmount answers nothing', async () => {
  const { teachFinish } = await import('../../../../platform/tauri/teach.js');
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount(null);
  emit('voice:lesson_step', { callId: 'c1', title: null, step });
  await settle();
  emit('voice:tool_call', { callId: 'c1', name: 'explain', arguments: '{}' });
  await settle();
  expect(voiceToolResult).toHaveBeenCalledTimes(1);

  vi.clearAllMocks();
  let land: (n: number) => void = () => undefined;
  vi.mocked(teachFinish).mockImplementationOnce(() => new Promise<number>((resolve) => { land = resolve; }));
  emit('voice:lesson_step', { callId: 'c2', title: null, step });
  await settle();
  emit('voice:tool_call', { callId: 'c2', name: 'explain', arguments: '{}' });
  await settle();
  await act(async () => { root.unmount(); });
  land(1);
  await settle();
  expect(voiceToolResult).not.toHaveBeenCalled();
  root = createRoot(document.createElement('div'));
});

test('spoken options and selection include native terminal agents with a distinct terminal identity', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  const chooseAgent = vi.fn();
  function TerminalProbe() {
    useVoiceTools({ ...options(null), destination: { kind: 'project', repositoryId: 'r', repositoryName: 'Exec' }, chooseAgent });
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
  await mount(null);
  emit('voice:tool_call', { callId: 'o1', name: 'open', arguments: '{"screen":"voice_settings"}' });
  await settle();
  expect(screens.showRoute).toHaveBeenCalledWith('voice');
  expect(voiceToolResult).toHaveBeenCalledWith('o1', { ok: true, shows: 'voice settings' });
});

test('open says so when the screen cannot be shown or there is no task yet', async () => {
  const { voiceToolResult } = await import('../../../../platform/tauri/voice.js');
  await mount(null);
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
  await mount(null);
  emit('voice:tool_call', { callId: 's1', name: 'stop_task', arguments: '{}' });
  await settle();
  expect(screens.stopRequest).toHaveBeenCalledTimes(1);
  expect(voiceToolResult).toHaveBeenCalledWith('s1', { ok: true, stopped: 'run the tests', stillRunning: 0 });
});
