import { expect, it, vi } from 'vitest';
import { CANVAS_COPY } from '../agent/model/failure-copy.js';
import { drain, inAct, live, mount, start, tab } from './support/canvas-agent-harness.js';
import { deferred, emitHarness, listening, MockShapeError, native, READY, RUN, runListens, SESSION, SUMMARY } from './support/canvas-agent-native-mocks.js';

vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

const completed = () => emitHarness({ kind: 'turn', status: 'completed' });
const order = (fn: ReturnType<typeof vi.fn>): number => fn.mock.invocationCallOrder[0] ?? Number.NaN;
const hostError = { code: 'canvas_session_active', message: 'x', retryable: false };

it('admits exactly one run and refuses inadmissible requests before any native call', async () => {
  await mount();
  expect(await start({ tabId: 'missing' })).toBe(false);
  expect(await start({ projectId: 'cp_other' })).toBe(false);
  expect(await start({ threadId: 'thread-other' })).toBe(false);
  expect(await start({ instruction: ' ' })).toBe(false);
  expect(await start({ selection: Array.from({ length: 101 }, (_, n) => ({ nodeId: `1:${n}`, label: 'l', kind: 'frame' as const })) })).toBe(false);
  expect(native.create).not.toHaveBeenCalled();
  expect(live.settle).not.toHaveBeenCalled();
  expect(await start()).toBe(true);
  expect(await start()).toBe(false);
  expect(native.create).toHaveBeenCalledTimes(1);
});

it('settles the tab, registers listeners, then creates; binds the run id before the one first send', async () => {
  await mount();
  expect(await start({ selection: [{ nodeId: '12:3', label: 'Hero', kind: 'frame' }] })).toBe(true);
  expect(order(live.settle)).toBeLessThan(runListens()[0]!.at);
  expect(runListens()[0]!.at).toBeLessThan(order(native.create));
  expect(runListens()[1]!.at).toBeLessThan(order(native.create));
  expect(order(native.create)).toBeLessThan(order(native.send));
  expect(native.send).toHaveBeenCalledTimes(1);
  expect(native.send.mock.calls[0]?.[3]).toContain(`run id ${RUN}`);
  expect(native.send.mock.calls[0]?.[3]).toContain('Hero (frame, id 12:3)');
  expect(live.agent.state.run).toMatchObject({ runId: RUN, phase: 'starting', tabId: 'tab-1' });
  await inAct(completed);
  await drain();
  const result = live.agent.state.results['tab-1']!;
  expect(order(native.close)).toBeLessThan(order(native.end));
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'completed' });
  expect(result).toMatchObject({ runId: RUN, status: 'completed', undone: false, message: null });
  expect(live.agent.state.run).toBeNull();
  expect(live.agent.state.notice).toBeNull();
  expect(listening('studio://run-activity') + listening('studio://generation')).toBe(0);
});

it('sends a design-only turn when the image model is null and freezes the request at claim', async () => {
  await mount();
  const selection = [{ nodeId: '1:1', label: 'Original', kind: 'shape' as const }];
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await inAct(() => { live.agent.start({ ...{ projectId: 'cp_1', tabId: 'tab-1', threadId: 'thread-1', instruction: 'Hero', harnessId: 'codex', modelId: 'm', agentLabel: 'Codex' }, imageModel: null, selection }); });
  selection[0]!.label = 'Mutated';
  live.tabs = [{ ...tab, title: 'Renamed later' }];
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  const text = String(native.send.mock.calls[0]?.[3]);
  expect(text).toContain('Original');
  expect(text).toContain('Canvas: "Onboarding"');
  expect(text).toContain('Do not call canvas_generate_image');
  expect(text).not.toContain('Image model:');
});

it('maps a confirmed unchanged completion and a failed turn to their statuses and end outcomes', async () => {
  await mount();
  native.end.mockResolvedValueOnce({ summary: { created: 0, updated: 0, deleted: 0, images: [] } });
  await start();
  await inAct(completed);
  await drain();
  expect(live.agent.state.results['tab-1']?.status).toBe('unchanged');
  await inAct(() => { live.agent.reclaim('tab-1'); });
  await start();
  await inAct(() => emitHarness({ kind: 'error', failure: { code: 'needs_sign_in', message: 'raw backend text', retryable: false } }));
  await drain();
  const failed = live.agent.state.results['tab-1']!;
  expect(failed.status).toBe('failed');
  expect(native.end).toHaveBeenLastCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'failed' });
  expect(failed.message).not.toContain('raw backend text');
  expect(live.agent.state.notice?.message).toBe(failed.message);
});

it('publishes only a notice, with no run id, result, close or run end, when create fails', async () => {
  await mount();
  native.create.mockRejectedValueOnce(hostError);
  await start();
  expect(live.agent.state.run).toBeNull();
  expect(live.agent.state.results).toEqual({});
  expect(live.agent.state.notice).toEqual({ tabId: 'tab-1', projectId: 'cp_1', threadId: 'thread-1', message: CANVAS_COPY.active });
  expect(native.close).not.toHaveBeenCalled();
  expect(native.end).not.toHaveBeenCalled();
  expect(native.send).not.toHaveBeenCalled();
  expect(listening('studio://run-activity')).toBe(0);
  native.create.mockRejectedValueOnce({ code: 'host_unresponsive', message: 'x', retryable: true });
  await start();
  expect(live.agent.state.notice?.message).toBe(CANVAS_COPY.timeout);
  expect(native.create).toHaveBeenCalledTimes(2); // never retried automatically within one start
});

it('closes the session a malformed create reply carried, and never ends a run it never learned', async () => {
  await mount();
  native.create.mockRejectedValueOnce(new MockShapeError('session-9'));
  await start();
  expect(native.close).toHaveBeenCalledWith('thread-1', 'cp_1', 'session-9');
  expect(native.end).not.toHaveBeenCalled();
  expect(live.agent.state.run).toBeNull();
  expect(live.agent.state.notice?.message).toBe(CANVAS_COPY.start);
});

it('keeps the owner in blocked recovery when that close fails, and recovers by manual retry only', async () => {
  await mount();
  native.create.mockRejectedValueOnce(new MockShapeError('session-9'));
  native.close.mockRejectedValueOnce(new Error('offline'));
  await start();
  const run = live.agent.state.run!;
  expect(run.phase).toBe('blocked');
  expect(run.runId).toBeNull();
  expect(run.recovery?.retryLabel).toBe('Try stopping again');
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(await live.agent.settleForTab('tab-1')).toBe(false);
  await inAct(() => live.agent.stop()); // blocked runs are not stoppable
  expect(native.close).toHaveBeenCalledTimes(1);
  await inAct(() => run.recovery?.onRetry());
  await drain();
  expect(native.close).toHaveBeenCalledTimes(2);
  expect(live.agent.state.run).toBeNull();
  expect(native.end).not.toHaveBeenCalled();
});

it('does not create or listen when the tab cannot be settled or listeners cannot register', async () => {
  await mount();
  live.settle.mockRejectedValueOnce(new Error('unsafe'));
  await start();
  expect(live.agent.state.notice?.message).toBe(CANVAS_COPY.sync);
  expect(runListens()).toHaveLength(0);
  expect(native.create).not.toHaveBeenCalled();
  native.on.mockRejectedValueOnce(new Error('listen'));
  await start();
  expect(live.agent.state.notice?.message).toBe(CANVAS_COPY.progress);
  expect(native.create).not.toHaveBeenCalled();
  expect(listening('studio://run-activity') + listening('studio://generation')).toBe(0);
});

it('stop during create never sends the prompt, closes once and ends as stopped', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await start();
  await inAct(() => live.agent.stop());
  expect(live.agent.state.run?.phase).toBe('settling');
  await inAct(() => live.agent.stop()); // not stoppable while settling
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  expect(native.send).not.toHaveBeenCalled();
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'stopped' });
  expect(live.agent.state.results['tab-1']).toMatchObject({ status: 'stopped', message: null });
});

it('stops a running turn once even when asked twice, then offers no second end', async () => {
  await mount();
  await start();
  await inAct(() => { live.agent.stop(); live.agent.stop(); });
  await drain();
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(live.agent.state.results['tab-1']?.status).toBe('stopped');
});

it('retains the exact owner when stop cannot close, then closes and ends once after a manual retry', async () => {
  await mount();
  await start();
  native.close.mockRejectedValueOnce(new Error('offline'));
  await inAct(() => live.agent.stop());
  await drain();
  const run = live.agent.state.run!;
  expect(run.phase).toBe('blocked');
  expect(run.runId).toBe(RUN);
  expect(native.end).not.toHaveBeenCalled();
  expect(await live.agent.settleForThreads(new Set(['thread-1']))).toBe(false);
  await inAct(() => run.recovery?.onRetry());
  await drain();
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'stopped' });
  expect(live.agent.state.run).toBeNull();
  expect(live.agent.state.results['tab-1']?.status).toBe('stopped');
});

it('closes first and ends after unmount during create, without prompting or publishing', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await start();
  await live.unmount();
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  expect(native.send).not.toHaveBeenCalled();
  expect(native.close).toHaveBeenCalledWith('thread-1', 'cp_1', SESSION);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'stopped' });
  expect(native.end).toHaveBeenCalledTimes(1);
});

it('treats an unconfirmed run end as final: one attempt, failed result, no Undo run', async () => {
  await mount();
  native.end.mockRejectedValueOnce(new Error('unknown'));
  await start();
  await inAct(completed);
  await drain();
  expect(native.end).toHaveBeenCalledTimes(1);
  const result = live.agent.state.results['tab-1']!;
  expect(result).toMatchObject({ status: 'failed', message: CANVAS_COPY.unconfirmed, summary: { created: 0, images: [] } });
  await inAct(() => live.agent.undoRun('cp_1', RUN));
  expect(native.undo).not.toHaveBeenCalled();
  native.end.mockResolvedValueOnce({ summary: { created: 1, updated: 0, deleted: 0, images: ['zz'] } });
  await inAct(() => { live.agent.reclaim('tab-1'); });
  await start();
  await inAct(completed);
  await drain();
  expect(live.agent.state.results['tab-1']?.status).toBe('failed'); // malformed summary is not trusted
});

it('keeps a very large valid image list authoritative and undoes one run at a time', async () => {
  await mount();
  const images = Array.from({ length: 80 }, (_, n) => n.toString(16).padStart(40, '0'));
  native.end.mockResolvedValueOnce({ summary: { ...SUMMARY.summary, images } });
  await start();
  await inAct(completed);
  await drain();
  expect(live.agent.state.results['tab-1']?.summary.images).toEqual(images);
  const gate = deferred<unknown>();
  native.undo.mockReturnValueOnce(gate.promise);
  await inAct(() => { void live.agent.undoRun('cp_1', RUN); void live.agent.undoRun('cp_1', RUN); });
  expect(native.undo).toHaveBeenCalledTimes(1);
  expect(native.undo).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN });
  gate.resolve({ undone: 3 });
  await drain();
  expect(live.agent.state.results['tab-1']?.undone).toBe(true);
  await inAct(() => live.agent.undoRun('cp_1', RUN));
  expect(native.undo).toHaveBeenCalledTimes(1);
});

it('publishes an undo failure or malformed undo reply as a notice and leaves the result retryable', async () => {
  await mount();
  await start();
  await inAct(completed);
  await drain();
  native.undo.mockRejectedValueOnce(new Error('offline'));
  await inAct(() => live.agent.undoRun('cp_1', RUN));
  expect(live.agent.state.notice).toEqual({ tabId: 'tab-1', projectId: 'cp_1', threadId: 'thread-1', message: CANVAS_COPY.undo });
  native.undo.mockResolvedValueOnce({ undone: 'one' });
  await inAct(() => live.agent.undoRun('cp_1', RUN));
  expect(live.agent.state.results['tab-1']?.undone).toBe(false);
  expect(native.undo).toHaveBeenCalledTimes(2);
});
