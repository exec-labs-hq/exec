import { expect, it, vi } from 'vitest';
import { drain, inAct, live, mount, start } from './support/canvas-agent-harness.js';
import { deferred, emitHarness, emitStudio, listening, native, READY, RUN, runListens } from './support/canvas-agent-native-mocks.js';

vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

const none = () => listening('studio://run-activity') + listening('studio://generation');
const changeAccount = () => inAct(() => { live.account = 'user-2'; live.bump(); });
const activity = (patch: Record<string, unknown> = {}) => ({
  projectId: 'cp_1', runId: RUN, callId: 'c1', tool: 'canvas_read', effect: 'read', state: 'started', ...patch,
});

it('an account change during create makes no cross-account call and publishes nothing', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await start();
  await changeAccount();
  expect(live.agent.state.run).toBeNull();
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  expect(native.send).not.toHaveBeenCalled();
  expect(native.close).not.toHaveBeenCalled(); // native owns old-account cleanup
  expect(native.end).not.toHaveBeenCalled();
  expect(live.agent.state).toEqual({ run: null, results: {}, notice: null });
  expect(none()).toBe(0);
});

it('native retirement during a run releases the handle without closing, ending or publishing', async () => {
  await mount();
  await start();
  await inAct(() => emitStudio('studio://retired', {}));
  await drain();
  expect(live.agent.state).toEqual({ run: null, results: {}, notice: null });
  expect(native.close).not.toHaveBeenCalled();
  expect(native.end).not.toHaveBeenCalled();
  expect(none()).toBe(0);
  await inAct(() => { emitHarness({ kind: 'turn', status: 'completed' }); emitStudio('studio://run-activity', activity()); });
  expect(live.agent.state.run).toBeNull();
  expect(await start()).toBe(true); // a fresh owner may start after retirement
  expect(native.create).toHaveBeenCalledTimes(2);
});

it('retirement clears earlier results so nothing crosses accounts', async () => {
  await mount();
  await start();
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  expect(live.agent.state.results['tab-1']).toBeDefined();
  await changeAccount();
  expect(live.agent.state.results).toEqual({});
});

it('an account change while run.end is pending publishes no result', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.end.mockReturnValueOnce(gate.promise);
  await start();
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  expect(native.end).toHaveBeenCalledTimes(1);
  await changeAccount();
  gate.resolve({ summary: { created: 1, updated: 0, deleted: 0, images: [] } });
  await drain();
  expect(live.agent.state).toEqual({ run: null, results: {}, notice: null });
  expect(none()).toBe(0);
});

it('a closed tab does not stop native settlement, but its result is not retained', async () => {
  await mount();
  await start();
  live.tabs = [];
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(live.agent.state.results).toEqual({});
  expect(live.agent.state.run).toBeNull();
});

it('a tab that disappears before the first send prevents the prompt', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await start();
  live.tabs = [];
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  expect(native.send).not.toHaveBeenCalled();
  expect(native.close).toHaveBeenCalledTimes(1);
});

it('a settleTab that resolves after the account changed never reaches native create', async () => {
  await mount();
  const gate = deferred<void>();
  live.settle.mockReturnValueOnce(gate.promise);
  await start();
  await changeAccount();
  gate.resolve();
  await drain();
  expect(native.create).not.toHaveBeenCalled();
  expect(runListens()).toHaveLength(0);
});
