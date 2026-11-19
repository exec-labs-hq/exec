import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CompanionAction, CompanionPick, CompanionState } from '../../../../platform/tauri/companion.js';
import { MODELS_WAIT_MS, useCompanionPill } from '../useCompanionPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bus = vi.hoisted(() => ({
  sync: vi.fn(async (_state: unknown) => undefined),
  handler: null as ((action: CompanionAction) => void) | null,
  chooseHandler: null as ((pick: CompanionPick) => void) | null,
  stop: vi.fn(),
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: bus.sync,
  onCompanionAction: async (handler: (action: CompanionAction) => void) => { bus.handler = handler; return bus.stop; },
  onCompanionChoose: async (handler: (pick: CompanionPick) => void) => { bus.chooseHandler = handler; return bus.stop; },
}));

const live: CompanionState = { sessionState: 'listening', muted: false, destination: 'Tasks' };
const handlers = { onMuteChange: vi.fn(), onEnd: vi.fn(), onStopLesson: vi.fn(), onOpenConsole: vi.fn(), onChoose: vi.fn(), onStart: vi.fn(async (): Promise<void> => undefined) };
let root: ReturnType<typeof createRoot>;

function Probe({ state, launcher = false, pending = false }: { state: CompanionState | null; launcher?: boolean; pending?: boolean }): null {
  useCompanionPill(state, handlers, launcher, pending);
  return null;
}
const render = async (state: CompanionState | null): Promise<void> => {
  await act(async () => { root.render(<Probe state={state} />); });
};

beforeEach(() => {
  vi.clearAllMocks();
  bus.handler = null;
  bus.chooseHandler = null;
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('the pill is shown with the call state, updated as it changes, and hidden when there is none', async () => {
  await render(live);
  await render({ ...live, sessionState: 'speaking' });
  await render({ ...live, sessionState: 'speaking', muted: true });
  await render(null);
  expect(bus.sync.mock.calls.map(([state]) => state)).toEqual([
    live,
    { ...live, sessionState: 'speaking' },
    { ...live, sessionState: 'speaking', muted: true },
    null,
  ]);
});

test('an equal state is not sent again, so the window does not flicker', async () => {
  await render(live);
  await render({ ...live });
  expect(bus.sync).toHaveBeenCalledTimes(1);
});

test('only an enabled idle launcher starts voice, and concurrent clicks share one admission', async () => {
  let finish = (): void => undefined;
  handlers.onStart.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  await render(null);
  act(() => bus.handler?.('start_voice'));
  expect(handlers.onStart).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe state={null} launcher />));
  expect(bus.sync).toHaveBeenLastCalledWith(null, true);
  act(() => { bus.handler?.('start_voice'); bus.handler?.('start_voice'); });
  expect(handlers.onStart).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await Promise.resolve(); });
  await render(live);
  act(() => bus.handler?.('start_voice'));
  expect(handlers.onStart).toHaveBeenCalledTimes(1);
});

test('a launcher start that rejects or finishes without starting re-pushes idle launcher state at once', async () => {
  await act(async () => root.render(<Probe state={null} launcher />));
  bus.sync.mockClear();
  handlers.onStart.mockRejectedValueOnce(new Error('denied'));
  await act(async () => { bus.handler?.('start_voice'); await Promise.resolve(); });
  expect(bus.sync).toHaveBeenCalledWith(null, true);

  bus.sync.mockClear();
  handlers.onStart.mockResolvedValueOnce(false as never);
  await act(async () => { bus.handler?.('start_voice'); await Promise.resolve(); });
  expect(bus.sync).toHaveBeenCalledWith(null, true);
});

test('leaving the screen hides the pill', async () => {
  await render(live);
  bus.sync.mockClear();
  await act(async () => { root.unmount(); });
  expect(bus.sync).toHaveBeenCalledWith(null);
  root = createRoot(document.createElement('div'));
});

test('every control used on the pill reaches the call, once each', async () => {
  await render(live);
  act(() => { bus.handler?.('mute'); bus.handler?.('unmute'); bus.handler?.('end'); bus.handler?.('open_console'); bus.handler?.('stop_lesson'); });
  expect(handlers.onMuteChange.mock.calls).toEqual([[true], [false]]);
  expect(handlers.onEnd).toHaveBeenCalledTimes(1);
  expect(handlers.onStopLesson).toHaveBeenCalledTimes(1);
  expect(handlers.onOpenConsole).toHaveBeenCalledTimes(1);
  expect(handlers.onChoose).not.toHaveBeenCalled();
});

test('a place, model or effort picked on the pill reaches the call with its kind and id', async () => {
  await render(live);
  act(() => {
    bus.chooseHandler?.({ kind: 'place', id: 'project:1' });
    bus.chooseHandler?.({ kind: 'model', id: 'h/m' });
    bus.chooseHandler?.({ kind: 'effort', id: 'high' });
  });
  expect(handlers.onChoose.mock.calls).toEqual([
    [{ kind: 'place', id: 'project:1' }], [{ kind: 'model', id: 'h/m' }], [{ kind: 'effort', id: 'high' }],
  ]);
  expect(handlers.onMuteChange).not.toHaveBeenCalled();
});

test('the places offered are forwarded with the current one, resent when they change and dropped when gone', async () => {
  const choices = [{ id: 'tasks', name: 'Tasks' }, { id: 'project:1', name: 'Vox' }];
  await render({ ...live, choices, selected: 'tasks' });
  await render({ ...live, choices: choices.map((choice) => ({ ...choice })), selected: 'tasks' });
  await render({ ...live, choices, selected: 'project:1' });
  await render(live);
  expect(bus.sync.mock.calls.map(([state]) => state)).toEqual([
    { ...live, choices, selected: 'tasks' },
    { ...live, choices, selected: 'project:1' },
    live,
  ]);
});

test('listening for picks stops when the pill goes away', async () => {
  await render(live);
  await act(async () => { root.unmount(); });
  expect(bus.stop).toHaveBeenCalledTimes(2);
  root = createRoot(document.createElement('div'));
});

test('a pill that cannot be shown ends the call, so the microphone is never open unseen', async () => {
  bus.sync.mockRejectedValueOnce(new Error('no window'));
  await render(live);
  expect(handlers.onEnd).toHaveBeenCalledTimes(1);
});

test('failing to hide does nothing, because there is no call to protect', async () => {
  await render(live);
  bus.sync.mockRejectedValueOnce(new Error('no window'));
  await render(null);
  expect(handlers.onEnd).not.toHaveBeenCalled();
});

test('the lesson step is shown on the pill and changes as the lesson goes on, without hiding it', async () => {
  await render({ ...live, lesson: { step: 1, total: 3 } });
  await render({ ...live, lesson: { step: 2, total: 3 } });
  await render(live);
  expect(bus.sync.mock.calls.map(([state]) => (state as CompanionState | null)?.lesson)).toEqual([
    { step: 1, total: 3 }, { step: 2, total: 3 }, undefined,
  ]);
});

test('a failed end is synced to the floating pill and clears when it recovers', async () => {
  await render({ ...live, endFailed: true });
  await render(live);
  expect(bus.sync.mock.calls.map(([state]) => state)).toEqual([{ ...live, endFailed: true }, live]);
});

test('configuration feedback is forwarded immediately and clears without changing the conversation', async () => {
  const agent = {harnessId:'codex',harnessName:'Codex',modelId:'gpt-6.2',modelName:'GPT-6.2'};
  const bound = {...live,destination:'Research partner',agent};
  await render({...bound,configurationPending:true});
  await render({...bound,configurationError:'Connect the agent in Settings and try again.'});
  await render(bound);
  expect(bus.sync.mock.calls.map(([state])=>state)).toEqual([
    {...bound,configurationPending:true},
    {...bound,configurationError:'Connect the agent in Settings and try again.'},bound,
  ]);
});

test('configuration pending bypasses the old model-catalog grace period', async () => {
  vi.useFakeTimers();
  try {
    await render({...live,models:[{id:'gpt-6.2',name:'GPT-6.2'}],model:'gpt-6.2'});
    bus.sync.mockClear();
    await act(async () => root.render(<Probe state={{...live,configurationPending:true}} pending />));
    expect(bus.sync).toHaveBeenCalledExactlyOnceWith({...live,configurationPending:true});
  } finally { vi.useRealTimers(); }
});

test('the agent identity is forwarded, resent when it changes and dropped when it is gone', async () => {
  const codex = { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' };
  await render({ ...live, agent: codex });
  await render({ ...live, agent: { ...codex } });
  await render({ ...live, agent: { harnessId: 'pi', harnessName: 'Pi' } });
  await render(live);
  expect(bus.sync.mock.calls.map(([state]) => state)).toEqual([
    { ...live, agent: codex },
    { ...live, agent: { harnessId: 'pi', harnessName: 'Pi' } },
    live,
  ]);
});

test('a long or control-laden destination is sent as a valid native payload, keeping the agent', async () => {
  const project = `Pro\u0085ject ${'\u{1F600}'.repeat(120)}`;
  await render({ ...live, destination: `${project} - Claude Code` });
  const sent = bus.sync.mock.calls.at(-1)?.[0] as { destination: string };
  expect([...sent.destination].length).toBeLessThanOrEqual(80);
  expect(sent.destination).not.toMatch(/\p{Cc}/u);
  expect(sent.destination).toBe(sent.destination.trim());
  expect(sent.destination.endsWith(' - Claude Code')).toBe(true);
  expect(sent.destination).toContain('\u2026');
  await render({ ...live, destination: `${'x'.repeat(200)}` });
  expect([...(bus.sync.mock.calls.at(-1)?.[0] as { destination: string }).destination]).toHaveLength(80);
});

test('a regular destination is unchanged, and one with nothing left falls back to Tasks', async () => {
  await render({ ...live, destination: 'vox - Codex' });
  expect((bus.sync.mock.calls.at(-1)?.[0] as { destination: string }).destination).toBe('vox - Codex');
  await render({ ...live, destination: ' \u0007\u0085 ' });
  expect((bus.sync.mock.calls.at(-1)?.[0] as { destination: string }).destination).toBe('Tasks');
});

test('the models offered are forwarded with the current model and effort, resent when they change and dropped when gone', async () => {
  const models = [{ id: 'h/m', name: 'Sonnet', group: 'Claude Code', harnessId: 'h', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }];
  await render({ ...live, models, model: 'h/m', effort: 'low' });
  await render({ ...live, models: models.map((model) => ({ ...model })), model: 'h/m', effort: 'low' });
  await render({ ...live, models, model: 'h/m', effort: 'high' });
  await render(live);
  expect(bus.sync.mock.calls.map(([state]) => state)).toEqual([
    { ...live, models, model: 'h/m', effort: 'low' },
    { ...live, models, model: 'h/m', effort: 'high' },
    live,
  ]);
});

test('a switch to an agent whose models are still being read waits for them, but only so long, and never holds other changes', async () => {
  vi.useFakeTimers();
  try {
    const withModels: CompanionState = { ...live, models: [{ id: 'a', name: 'A' }], model: 'a' };
    await act(async () => { root.render(<Probe state={withModels} />); });
    bus.sync.mockClear();

    await act(async () => { root.render(<Probe state={{ ...live, agent: { harnessId: 'x', harnessName: 'X', } }} pending />); });
    expect(bus.sync).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(MODELS_WAIT_MS); });
    expect(bus.sync).toHaveBeenCalledTimes(1);
    expect(bus.sync.mock.lastCall?.[0]).not.toHaveProperty('models');

    await act(async () => { root.render(<Probe state={withModels} />); });
    bus.sync.mockClear();
    await act(async () => { root.render(<Probe state={{ ...live, muted: true }} pending />); });
    expect(bus.sync).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
