import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as TauriClient from '../../../../platform/tauri/client.js';
import { useVoiceDestination } from '../useVoiceDestination.js';
import { TASKS_DESTINATION, type ProjectOption } from '../../model/destination.js';
import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { useVoiceTools } from '../useVoiceTools.js';

const bus = vi.hoisted(() => {
  if (typeof window !== 'undefined') Reflect.set(window, '__TAURI_INTERNALS__', {});
  return {
    handlers: new Map<string, (payload: unknown) => void>(),
    invoke: vi.fn(),
    toolResult: vi.fn(async (_callId: string, _output: unknown) => undefined),
    rejectCreate: false,
    coldHarness: null as string | null,
  };
});

vi.mock('../../../../platform/tauri/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriClient>();
  return { ...actual, invokeFinite: (cmd: string, args?: unknown) => bus.invoke(cmd, args) };
});

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, fn: (payload: unknown) => void) => {
    bus.handlers.set(name, fn);
    return () => { bus.handlers.delete(name); };
  }),
}));

vi.mock('../../../../platform/tauri/voice.js', () => ({
  voiceToolResult: (callId: string, output: unknown) => bus.toolResult(callId, output),
}));

vi.mock('../../../loops/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../loops/public.js')>();
  return {
    ...actual,
    createLoopFromVoice: (input: Parameters<typeof actual.createLoopFromVoice>[0]) =>
      bus.rejectCreate ? Promise.reject(new Error('boom')) : actual.createLoopFromVoice(input),
  };
});

vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({
    items: [
      { harnessId: 'codex', displayName: 'Codex', models: [{ id: 'gpt-5-codex' }] },
      { harnessId: bus.coldHarness ?? 'claude_code', displayName: 'Claude Code', capabilities: { modelSelection: 'dynamic' },
        models: bus.coldHarness ? [] : [{ id: 'claude-sonnet-4-5' }, { id: 'claude-opus-4-1' }] },
    ],
  }),
  formatHarnessName: (id: string) => (id === 'claude_code' ? 'Claude Code' : 'Codex'),
}));

vi.mock('../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: [{ id: 'terminal:curated:agy', displayName: 'AGY' }] }),
  launchableTerminalAgents: (items: unknown[]) => items,
  launchableSelectorTerminals: ({ items }: { items: unknown[] }) => items,
}));

const projects: ProjectOption[] = [
  { repositoryId: 'repo-exec', repositoryName: 'Exec', threadId: 'wt-1' },
  { repositoryId: 'repo-vox', repositoryName: 'Vox', threadId: 'wt-2' },
];

const screenPorts = { showRoute: vi.fn(async () => undefined), showLatestTask: vi.fn(() => false), stopRequest: vi.fn(async () => ({})), steerRequest: vi.fn(async () => ({})) };

let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  vi.clearAllMocks();
  bus.handlers.clear();
  bus.rejectCreate = false;
  bus.coldHarness = null;
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  await act(async () => root.unmount());
});

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
};
const emit = (callId: string, name: string, args: Record<string, unknown>) =>
  bus.handlers.get('voice:tool_call')?.({ callId, name, arguments: JSON.stringify(args) });

test('chains switch_project -> choose_agent -> create_loop in one voice turn and starts Run when run_now is true', async () => {
  bus.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'loop_save') return { loopId: 'loop_voice_1' };
    if (cmd === 'loop_run_start') return { runId: 'run_voice_1', admitted: true, reasonCode: null };
    return {};
  });

  function Probe() {
    const selection = useVoiceDestination(null, projects);
    useVoiceTools({
      ...selection,
      projects,
      pickAgent: vi.fn(),
      loadModels: vi.fn(async () => []),
      ...screenPorts,
    });
    return null;
  }

  await act(async () => root.render(<Probe />));
  await flush();

  // ASR homophone "exact" -> switches to "Exec", selects Claude Code + Sonnet, and creates + starts Loop before React re-renders!
  await act(async () => {
    emit('c1', 'switch_project', { project: 'exact' });
    emit('c2', 'choose_agent', { agent: 'Claude Code', model: 'sonnet' });
    emit('c3', 'create_loop', {
      goal: 'Check flaky desktop tests and report regressions.',
      name: 'Voice flaky audit',
      times: ['09:00', '17:00'],
      weekdays: ['mon', 'wed', 'fri'],
      timezone: 'UTC',
      run_now: true,
    });
  });
  await flush();

  expect(bus.invoke).toHaveBeenCalledWith('loop_save', expect.objectContaining({
    action: 'create',
    repository_id: 'repo-exec',
    name: 'Voice flaky audit',
    goal: 'Check flaky desktop tests and report regressions.',
    schedule: { times: ['09:00', '17:00'], weekdays: 0b001_0101, timezone: 'UTC' },
    settings: expect.objectContaining({ harnessId: 'claude_code', modelId: 'claude-sonnet-4-5' }),
  }));
  expect(bus.invoke).toHaveBeenCalledWith('loop_run_start', expect.objectContaining({
    loop_id: 'loop_voice_1',
  }));
  expect(bus.toolResult).toHaveBeenCalledWith('c3', expect.objectContaining({
    ok: true,
    loopId: 'loop_voice_1',
    loopName: 'Voice flaky audit',
    project: 'Exec',
    agent: 'Claude Code',
    model: 'claude-sonnet-4-5',
    startedNow: true,
  }));
});

async function deferProjectAgentChoice(harnessId: string) {
  bus.coldHarness = harnessId;
  bus.invoke.mockImplementation(async (command: string) => command === 'loop_save' ? { loopId: 'deferred-loop' } : {});
  let finish!: (models: readonly HarnessModel[]) => void;
  const loadModels = vi.fn(() => new Promise<readonly HarnessModel[]>(resolve => { finish = resolve; }));
  function Probe({ revision }: { revision: number }) {
    useVoiceTools({
      destination: { kind: 'project', repositoryId: 'repo-exec', repositoryName: 'Exec' },
      accountId: 'account', callSessionId: 'call', selectionRevision: revision,
      projects, agentPick: null, chooseDestination: vi.fn(), chooseAgent: vi.fn(),
      pickAgent: vi.fn(), loadModels, ...screenPorts,
    });
    return null;
  }
  const render = (revision: number) => act(async () => root.render(<Probe revision={revision} />));
  await render(0);
  emit('deferred-agent', 'choose_agent', { agent: 'Claude Code', model: 'sonnet' });
  expect(loadModels).toHaveBeenCalledExactlyOnceWith(harnessId);
  emit('deferred-loop', 'create_loop', { goal: 'Audit dependencies.', scheduled: false });
  await flush();
  expect(bus.invoke).not.toHaveBeenCalled();
  return { render, finish };
}

const sonnet = { id: 'claude-sonnet-4-5', displayName: 'Sonnet', isDefault: true };

test('Loop creation waits for a cold catalog before using the requested model', async () => {
  const { finish } = await deferProjectAgentChoice('claude-cold-success');
  finish([sonnet]);
  await flush();
  expect(bus.invoke).toHaveBeenCalledExactlyOnceWith('loop_save', expect.objectContaining({
    repository_id: 'repo-exec', settings: expect.objectContaining({ harnessId: 'claude-cold-success', modelId: sonnet.id }),
  }));
});

test.each(['unavailable model', 'changed selection'])('a dependent Loop is refused after an %s', async (reason) => {
  const { render, finish } = await deferProjectAgentChoice(`claude-cold-${reason.replaceAll(' ', '-')}`);
  if (reason === 'changed selection') await render(1);
  finish(reason === 'changed selection' ? [sonnet] : []);
  await flush();
  expect(bus.invoke).not.toHaveBeenCalled();
  expect(bus.toolResult).toHaveBeenCalledWith('deferred-loop', { ok: false, error: expect.stringContaining('could not be confirmed') });
});

test('a newer agent choice on the same project cannot revive the older dependent Loop', async () => {
  const { finish } = await deferProjectAgentChoice('claude-cold-superseded');
  emit('newer-choice', 'choose_agent', { agent: 'Codex' });
  finish([sonnet]);
  await flush();
  expect(bus.invoke).not.toHaveBeenCalled();
  expect(bus.toolResult).toHaveBeenCalledWith('newer-choice', expect.objectContaining({ ok: true, agent: 'Codex' }));
  expect(bus.toolResult).toHaveBeenCalledWith('deferred-loop', { ok: false, error: expect.stringContaining('call changed') });
});

test('asks which project when spoken on Tasks with multiple projects, and refuses terminal-only shells for Loops', async () => {
  function Probe() {
    useVoiceTools({
      destination: TASKS_DESTINATION,
      projects,
      agentPick: null,
      chooseDestination: vi.fn(),
      chooseAgent: vi.fn(),
      pickAgent: vi.fn(),
      loadModels: vi.fn(async () => []),
      ...screenPorts,
    });
    return null;
  }

  await act(async () => root.render(<Probe />));
  await flush();

  emit('ambig-proj', 'create_loop', { goal: 'Audit dependencies daily at 9am.' });
  expect(bus.toolResult).toHaveBeenCalledWith('ambig-proj', {
    ok: false,
    error: 'Which project should this Loop run in?',
    projects: ['Exec', 'Vox'],
  });

  emit('term-agent', 'create_loop', { project: 'Vox', agent: 'AGY', goal: 'Audit dependencies daily at 9am.' });
  expect(bus.toolResult).toHaveBeenCalledWith('term-agent', {
    ok: false,
    error: 'There is no ready coding agent called "AGY".',
    agents: ['Codex', 'Claude Code'],
  });
});

async function mountVoiceTools(): Promise<(callId: string, args: Record<string, unknown>) => void> {
  function Probe() {
    useVoiceTools({
      destination: { kind: 'project', repositoryId: 'repo-exec' } as never,
      projects,
      agentPick: null,
      chooseDestination: vi.fn(),
      chooseAgent: vi.fn(),
      pickAgent: vi.fn(),
      loadModels: vi.fn(async () => []),
      ...screenPorts,
    });
    return null;
  }
  await act(async () => root.render(<Probe />));
  await flush();
  return (callId, args) =>
    bus.handlers.get('voice:tool_call')?.({ callId, name: 'create_loop', arguments: JSON.stringify(args) });
}

test('a repeated create_loop delivery creates one Loop and starts one Run with a deterministic request id', async () => {
  bus.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'loop_save') return { loopId: 'loop_voice_2' };
    if (cmd === 'loop_run_start') return { runId: 'run_voice_2', admitted: true, reasonCode: null };
    return {};
  });
  const call = await mountVoiceTools();
  const args = { goal: 'Audit dependencies.', scheduled: false, run_now: true };
  call('dup-1', args);
  call('dup-1', args);
  await flush();

  expect(bus.invoke.mock.calls.filter(([cmd]) => cmd === 'loop_save')).toHaveLength(1);
  const starts = bus.invoke.mock.calls.filter(([cmd]) => cmd === 'loop_run_start');
  expect(starts).toHaveLength(1);
  expect(starts[0]![1]).toMatchObject({ loop_id: 'loop_voice_2', request_id: 'voice-loop-start:dup-1' });
});

test('an unexpected rejection still answers the call with a plain error and no unhandled rejection', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  bus.rejectCreate = true;
  const call = await mountVoiceTools();
  call('boom-1', { goal: 'Audit dependencies.', scheduled: false });
  await flush();
  process.off('unhandledRejection', unhandled);

  expect(bus.toolResult).toHaveBeenCalledWith('boom-1', {
    ok: false,
    error: "Couldn't create the Loop right now. Try again.",
  });
  expect(unhandled).not.toHaveBeenCalled();
});
