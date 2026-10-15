import { expect, it, vi } from 'vitest';
import { drain, inAct, live, mount, start } from './support/canvas-agent-harness.js';
import { deferred, emitHarness, emitStudio, native, READY, RUN } from './support/canvas-agent-native-mocks.js';

vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

const activity = (patch: Record<string, unknown> = {}) => ({
  projectId: 'cp_1', runId: RUN, callId: 'c1', tool: 'canvas_read', effect: 'read', state: 'started', ...patch,
});
const generation = (patch: Record<string, unknown> = {}) => ({
  projectId: 'cp_1', runId: RUN, generationId: 'g1', state: 'pending', done: 0, total: 2, model: 'model-a', ...patch,
});
const approval = (id: string) => ({
  kind: 'approval_request', nativeRequestId: id, title: 'Allow', summary: 'Edit',
  options: [{ id: 'allow', label: 'Allow', allows: true }],
});

it('derives phase and the generation label from exact-run signals only', async () => {
  await mount();
  await start();
  await inAct(() => emitStudio('studio://run-activity', activity()));
  expect(live.agent.state.run?.phase).toBe('reading');
  await inAct(() => {
    emitStudio('studio://run-activity', activity({ runId: 'other-run', callId: 'x', tool: 'canvas_update', effect: 'write' }));
    emitStudio('studio://run-activity', activity({ projectId: 'cp_2', callId: 'y', tool: 'canvas_update', effect: 'write' }));
    emitStudio('studio://generation', generation({ runId: undefined }));
  });
  expect(live.agent.state.run?.phase).toBe('reading');
  expect(live.agent.state.run?.generation).toBeNull();
  await inAct(() => {
    emitStudio('studio://run-activity', activity({ callId: 'c2', tool: 'canvas_generate_image', effect: 'external' }));
    emitStudio('studio://generation', generation());
  });
  expect(live.agent.state.run).toMatchObject({ phase: 'generating', generation: { done: 0, total: 2, model: 'model-a' } });
});

it('drops signals that arrive before the run id is bound and never replays them', async () => {
  await mount();
  const gate = deferred<unknown>();
  native.create.mockReturnValueOnce(gate.promise);
  await start();
  await inAct(() => emitStudio('studio://run-activity', activity({ tool: 'canvas_update', effect: 'write' })));
  gate.resolve({ ready: READY, runId: RUN });
  await drain();
  expect(live.agent.state.run?.phase).toBe('starting');
});

it('shows a harness decision as waiting, answers it, and refuses stale answers', async () => {
  await mount();
  await start();
  await inAct(() => emitHarness(approval('perm-1')));
  expect(live.agent.state.run?.phase).toBe('waiting');
  expect(live.agent.state.run?.decisions).toHaveLength(1);
  await expect(live.agent.respond('unknown', {})).rejects.toThrow('no longer available');
  native.respond.mockRejectedValueOnce(new Error('offline'));
  await expect(inAct(() => live.agent.respond('perm-1', { decision: 'allow' }))).rejects.toThrow('offline');
  expect(live.agent.state.run?.decisions).toHaveLength(1);
  await inAct(() => live.agent.respond('perm-1', { decision: 'allow' }));
  expect(native.respond).toHaveBeenLastCalledWith('thread-1', 'cp_1', 'session-1', 'perm-1', { decision: 'allow' });
  expect(live.agent.state.run?.decisions).toHaveLength(0);
  expect(live.agent.state.run?.phase).toBe('starting');
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  await expect(live.agent.respond('perm-1', {})).rejects.toThrow('no longer available');
});

it('ignores a decision from another session and bounds retained decisions', async () => {
  await mount();
  await start();
  await inAct(() => emitHarness(approval('foreign'), 'another-session'));
  expect(live.agent.state.run?.decisions).toHaveLength(0);
  await inAct(() => { for (let n = 0; n < 70; n += 1) emitHarness(approval(`p-${n}`)); });
  expect(live.agent.state.run?.decisions).toHaveLength(64);
});

it('ignores every late signal after the result is published', async () => {
  await mount();
  await start();
  await inAct(() => emitHarness({ kind: 'turn', status: 'completed' }));
  await drain();
  const before = live.agent.state;
  await inAct(() => {
    emitStudio('studio://run-activity', activity({ callId: 'late' }));
    emitStudio('studio://generation', generation({ generationId: 'late' }));
    emitHarness(approval('late'));
    emitHarness({ kind: 'activity', itemId: 'late', label: 'Late', status: 'started' });
  });
  expect(live.agent.state).toEqual(before);
  expect(live.agent.state.run).toBeNull();
});

it('hands a finished request back without starting, sending or purchasing anything', async () => {
  await mount();
  await start();
  await inAct(() => emitHarness({ kind: 'error', failure: { code: 'x', message: 'm', retryable: false } }));
  await drain();
  const creates = native.create.mock.calls.length;
  const sends = native.send.mock.calls.length;
  let taken: ReturnType<typeof live.agent.reclaim> = null;
  await inAct(() => { taken = live.agent.reclaim('tab-1'); });
  expect(taken).toMatchObject({ instruction: 'Design a hero', harnessId: 'codex' });
  expect(Object.isFrozen(taken)).toBe(true);
  expect(live.agent.state.results['tab-1']).toBeUndefined();
  expect(live.agent.reclaim('tab-1')).toBeNull();
  expect(native.create.mock.calls.length).toBe(creates);
  expect(native.send.mock.calls.length).toBe(sends);
  await inAct(() => live.agent.dismissNotice());
  expect(live.agent.state.notice).toBeNull();
});

it('settles matching threads and tabs and leaves other work alone', async () => {
  await mount();
  expect(await live.agent.settleForThreads(new Set(['thread-1']))).toBe(true);
  await start();
  expect(await live.agent.settleForThreads(new Set(['another-thread']))).toBe(true);
  expect(await live.agent.settleForTab('another-tab')).toBe(true);
  expect(native.close).not.toHaveBeenCalled();
  expect(live.agent.state.run).not.toBeNull();
  let settled = false;
  await inAct(async () => { settled = await live.agent.settleForTab('tab-1'); });
  expect(settled).toBe(true);
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: RUN, outcome: 'stopped' });
  expect(live.agent.state.run).toBeNull();
});
