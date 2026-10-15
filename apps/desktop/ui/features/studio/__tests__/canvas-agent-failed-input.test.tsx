import { expect, it, vi } from 'vitest';
import { CANVAS_COPY } from '../agent/model/failure-copy.js';
import type { CanvasAgentStart } from '../agent/model/contracts.js';
import { drain, inAct, live, mount, request, start } from './support/canvas-agent-harness.js';
import { deferred, MockShapeError, native, READY, RUN } from './support/canvas-agent-native-mocks.js';

/**
 * NEW-API SPECIFICATIONS for the failed-input seam (written against the CURRENT candidate before any
 * correction; failures are specification gaps, not production-defect RED; a compile or setup error
 * would not be a baseline at all). A start that returns true clears the composer, so when no native
 * run id or result exists the exact original input must still be recoverable through reclaim(tabId),
 * held by the same per-run owner machinery, never as a fabricated result.
 */
vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

const input = (): CanvasAgentStart => request({
  instruction: 'Design a pricing page\nwith three tiers', modelLabel: 'Opus', effort: 'high',
  imageModel: null, imageModelLabel: undefined,
  selection: [{ nodeId: '12:3', label: 'Hero', kind: 'frame' }],
  placement: { at: { x: 40, y: 80 } },
});
const begin = async (): Promise<boolean> => {
  let admitted = false;
  await inAct(() => { admitted = live.agent.start(input()); });
  await drain();
  return admitted;
};
const notice = (message: string) => ({ tabId: 'tab-1', projectId: 'cp_1', threadId: 'thread-1', message });
const reclaim = async (): Promise<CanvasAgentStart | null> => {
  let taken: CanvasAgentStart | null = null;
  await inAct(() => { taken = live.agent.reclaim('tab-1'); });
  return taken;
};
const nothingFabricated = (): void => {
  expect(live.agent.state.results).toEqual({});
  expect(live.agent.state.run).toBeNull();
  expect(native.end).not.toHaveBeenCalled();
};

it('a create failure with no run id keeps the exact input for reclaim and publishes a project/thread-fenced notice', async () => {
  await mount();
  native.create.mockRejectedValueOnce({ code: 'canvas_session_active', message: 'x', retryable: false });
  expect(await begin()).toBe(true);
  nothingFabricated();
  expect(live.agent.state.notice).toEqual(notice(CANVAS_COPY.active));
  const creates = native.create.mock.calls.length;
  const taken = await reclaim();
  expect(taken).toEqual(input());
  expect(Object.isFrozen(taken)).toBe(true);
  expect(live.agent.state.notice).toBeNull();
  expect(await reclaim()).toBeNull();
  expect(native.create.mock.calls.length).toBe(creates); // reclaim never starts, sends or purchases
  expect(native.send).not.toHaveBeenCalled();
});

it('every pre-session failure keeps the input: unsettled tab, listener registration, malformed reply with a closed session', async () => {
  await mount();
  live.settle.mockRejectedValueOnce(new Error('unsafe'));
  await begin();
  expect(live.agent.state.notice).toEqual(notice(CANVAS_COPY.sync));
  expect(await reclaim()).toEqual(input());
  native.on.mockRejectedValueOnce(new Error('listen'));
  await begin();
  expect(live.agent.state.notice).toEqual(notice(CANVAS_COPY.progress));
  expect(await reclaim()).toEqual(input());
  native.create.mockRejectedValueOnce(new MockShapeError('session-9'));
  await begin();
  expect(native.close).toHaveBeenCalledWith('thread-1', 'cp_1', 'session-9');
  expect(live.agent.state.notice).toEqual(notice(CANVAS_COPY.start));
  expect(await reclaim()).toEqual(input());
  nothingFabricated();
});

it('a stop before any session exists keeps the input without a result', async () => {
  await mount();
  const gate = deferred<unknown>();
  live.settle.mockReturnValueOnce(gate.promise);
  await begin();
  await inAct(() => live.agent.stop());
  gate.resolve(undefined);
  await drain();
  nothingFabricated();
  expect(native.create).not.toHaveBeenCalled();
  expect(await reclaim()).toEqual(input());
});

it('reclaim returns the input only for the exact current tab identities and keeps the notice until then (canonical 4.5)', async () => {
  await mount();
  native.create.mockRejectedValueOnce({ code: 'internal', message: 'x', retryable: false });
  await begin();
  const shown = live.agent.state.notice;
  expect(shown).toEqual(notice(CANVAS_COPY.start));
  for (const other of [[], [{ ...live.tabs[0]!, projectId: 'cp_other' }], [{ ...live.tabs[0]!, threadId: 'thread-other' }]]) {
    const original = live.tabs;
    live.tabs = other;
    expect(live.agent.reclaim('tab-1')).toBeNull();
    live.tabs = original;
  }
  expect(live.agent.state.notice).toEqual(shown); // a refused reclaim clears nothing
  expect(await reclaim()).toEqual(input());
  expect(live.agent.state.notice).toBeNull();
});

it('the input is held by one slot only: a new start, a result for the tab, and account change clear it', async () => {
  await mount();
  native.create.mockRejectedValueOnce({ code: 'internal', message: 'x', retryable: false });
  await begin();
  await inAct(() => live.agent.dismissNotice());
  expect(live.agent.state.notice).toBeNull(); // dismissal removes only the notice

  native.create.mockRejectedValueOnce({ code: 'internal', message: 'x', retryable: false });
  await begin();
  expect(live.agent.reclaim('another-tab')).toBeNull(); // exact tab only
  native.create.mockResolvedValueOnce({ ready: READY, runId: RUN });
  expect(await start({ instruction: 'second request' })).toBe(true); // a new start replaces the slot
  expect(await reclaim()).toBeNull(); // active run: nothing to reclaim

  await inAct(() => live.agent.stop());
  await drain();
  const result = live.agent.state.results['tab-1']!;
  expect(result.request.instruction).toBe('second request');
  expect((await reclaim())?.instruction).toBe('second request'); // the result wins; the first failed input is gone
  expect(await reclaim()).toBeNull();

  native.create.mockRejectedValueOnce({ code: 'internal', message: 'x', retryable: false });
  await begin();
  await inAct(() => { live.account = 'user-2'; live.bump(); });
  expect(await reclaim()).toBeNull();
  expect(live.agent.state.notice).toBeNull();
});

it('a malformed reply whose session cannot be closed stays blocked, then yields notice-only input after a manual retry', async () => {
  await mount();
  native.create.mockRejectedValueOnce(new MockShapeError('session-9'));
  native.close.mockRejectedValueOnce(new Error('offline'));
  await begin();
  const run = live.agent.state.run!;
  expect(run.phase).toBe('blocked');
  expect(live.agent.reclaim('tab-1')).toBeNull(); // owner retained: not reclaimable yet
  await inAct(() => run.recovery?.onRetry());
  await drain();
  expect(live.agent.state.notice).toEqual(notice(CANVAS_COPY.start));
  expect(await reclaim()).toEqual(input());
  nothingFabricated();
});
