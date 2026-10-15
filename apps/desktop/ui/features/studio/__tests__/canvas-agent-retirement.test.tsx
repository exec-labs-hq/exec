import { expect, it, vi } from 'vitest';
import { drain, inAct, live, request } from './support/canvas-agent-harness.js';
import { armRetired, mountMode, type RetiredControl } from './support/canvas-agent-modes.js';
import { emitHarness, native } from './support/canvas-agent-native-mocks.js';

/**
 * NEW-API SPECIFICATIONS for the required `studio://retired` listener (contracts 4.4), written against
 * the CURRENT candidate BEFORE any correction. A failure here is a specification gap in the candidate,
 * not a production-defect RED, and a pass is a control.
 */
vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

const holder: { control: RetiredControl | null } = { control: null };
const arm = (mode: RetiredControl['mode']) => () => { holder.control = armRetired(mode); };
const control = (): RetiredControl => holder.control!;
const nativeEffects = () => [native.create, native.send, native.respond, native.close, native.end];

it('a rejected required registration refuses start with zero native effects (same account) and retries only on explicit start', async () => {
  await mountMode({ onArmed: arm('reject') });
  await drain();
  await drain();
  expect(control().calls).toHaveLength(1); // no automatic retry after the failure
  control().mode = 'ok';
  let admitted = true;
  await inAct(() => { admitted = live.agent.start(request()); });
  await drain();
  expect(admitted).toBe(false);
  for (const effect of nativeEffects()) expect(effect).not.toHaveBeenCalled();
  expect(live.settle).not.toHaveBeenCalled();
  expect(live.agent.state.run).toBeNull();
  expect(native.on.mock.calls.filter(([name]) => name !== 'studio://retired')).toHaveLength(0);
  expect(control().calls).toHaveLength(2); // exactly one fresh registration for that explicit start
  await drain();
  expect(control().calls).toHaveLength(2);
  await inAct(() => { admitted = live.agent.start(request()); });
  await drain();
  expect(admitted).toBe(true);
  expect(native.create).toHaveBeenCalledTimes(1);
  expect(control().calls).toHaveLength(2);
});

it('a start from a child effect waits for the retirement registration to resolve before any native create', async () => {
  const outcome = await mountMode({ childStart: true, onArmed: arm('defer') });
  await drain();
  expect(outcome.admitted).toBe(true);
  expect(control().calls).toHaveLength(1);
  expect(live.agent.state.run?.phase).toBe('starting');
  expect(native.create).not.toHaveBeenCalled();
  expect(native.send).not.toHaveBeenCalled();
  await inAct(() => { control().calls[0]!.gate!.resolve(control().calls[0]!.unsubscribe); });
  await drain();
  expect(native.create).toHaveBeenCalledTimes(1);
});

it('a registration that fails after a child already claimed a run starts nothing natively and releases the claim', async () => {
  const outcome = await mountMode({ childStart: true, onArmed: arm('defer') });
  await drain();
  expect(outcome.admitted).toBe(true);
  await inAct(() => { control().calls[0]!.gate!.reject(new Error('retired registration failed')); });
  await drain();
  for (const effect of nativeEffects()) expect(effect).not.toHaveBeenCalled();
  expect(live.settle).not.toHaveBeenCalled();
  expect(live.agent.state.run).toBeNull();
  expect(control().calls).toHaveLength(1); // no automatic retry
});

it('StrictMode: an old captured callback delivered while the replacement is pending does not retire the current run, and stale resolves only unsubscribe', async () => {
  await mountMode({ strict: true, onArmed: arm('defer') });
  await drain();
  const calls = control().calls;
  expect(calls.length).toBeGreaterThanOrEqual(2);
  const old = calls[0]!;
  const current = calls[calls.length - 1]!;
  let admitted = false;
  await inAct(() => { admitted = live.agent.start(request()); });
  expect(admitted).toBe(true);
  await inAct(() => { old.handler({}); }); // captured OLD callback, replacement still pending
  expect(live.agent.state.run).not.toBeNull();
  await inAct(() => { current.gate!.resolve(current.unsubscribe); });
  await drain();
  expect(native.create).toHaveBeenCalledTimes(1);
  await inAct(() => { old.gate!.resolve(old.unsubscribe); }); // stale registration resolves late
  await drain();
  expect(old.unsubscribe).toHaveBeenCalledTimes(1);
  expect(current.unsubscribe).not.toHaveBeenCalled();
  expect(live.agent.state.run).not.toBeNull();
  await inAct(() => { old.handler({}); }); // still stale after it resolved
  expect(live.agent.state.run).not.toBeNull();
  await inAct(() => { current.handler({}); }); // the exact current registration retires the run
  expect(live.agent.state.run).toBeNull();
  expect(native.close).not.toHaveBeenCalled(); // no cross-account call, no fabricated epoch
});

it('control: healthy StrictMode start after mount completes normally and unsubscribes the stale registration once', async () => {
  await mountMode({ strict: true, onArmed: arm('ok') });
  await drain();
  const calls = control().calls;
  expect(calls.length).toBeGreaterThanOrEqual(2);
  let admitted = false;
  await inAct(() => { admitted = live.agent.start(request()); });
  await drain();
  expect(admitted).toBe(true);
  expect(native.create).toHaveBeenCalledTimes(1);
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(live.agent.state.results['tab-1']?.status).toBe('completed');
  expect(calls[0]!.unsubscribe).toHaveBeenCalledTimes(1);
  expect(calls[calls.length - 1]!.unsubscribe).not.toHaveBeenCalled();
});

it('control: healthy child-before-parent start creates only after the retirement registration was invoked', async () => {
  const outcome = await mountMode({ childStart: true, onArmed: arm('ok') });
  await drain();
  expect(outcome.admitted).toBe(true);
  expect(native.create).toHaveBeenCalledTimes(1);
  const at = native.on.mock.calls.findIndex(([name]) => name === 'studio://retired');
  expect(at).toBeGreaterThanOrEqual(0);
  expect(native.on.mock.invocationCallOrder[at]!).toBeLessThan(native.create.mock.invocationCallOrder[0]!);
  expect(control().calls).toHaveLength(1);
});
