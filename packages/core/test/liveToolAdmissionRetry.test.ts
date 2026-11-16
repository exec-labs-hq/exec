import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopTools } from '../src/voice/live/DesktopTools.js';
import { LiveCall, type BackendTask } from '../src/voice/live/LiveCall.js';
import { runLiveTool } from '../src/voice/live/runLiveTool.js';
import { TurnActivity } from '../src/voice/live/TurnActivity.js';

function toolContext(call: LiveCall) {
  return {
    call, activity: new TurnActivity(() => undefined), desktop: new DesktopTools(),
    isCurrent: () => true, recent: () => [],
  };
}

test('a capacity refusal remains truthful on retry, then admits the request once a slot opens', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tasks: BackendTask[] = [];
  const call = new LiveCall({ append: () => undefined }, {
    async *run(task) {
      tasks.push(task);
      if (task.id === 'occupied') await gate;
      yield { type: 'done' };
    },
  }, 1);
  t.after(async () => { release(); call.cancelAll(); await call.whenIdle(); });
  const ctx = toolContext(call);
  const signal = new AbortController().signal;
  const ask = (callId: string) => runLiveTool(ctx, {
    callId, name: 'start_task', args: { request: 'Check my files' },
  }, signal) as Promise<Record<string, unknown>>;
  assert.equal(call.handle({ id: 'occupied', request: 'Earlier work', context: [], offsetMs: 0 }), 'started');

  assert.equal((await ask('refused-1')).ok, false);
  assert.equal((await ask('refused-2')).ok, false, 'a refused request must never be reported as started');
  assert.equal(tasks.length, 1, 'neither refusal starts a worker');

  release();
  await call.whenIdle();
  assert.equal((await ask('accepted')).acknowledge, true, 'the same utterance can retry after capacity is available');
  await call.whenIdle();
  assert.equal((await ask('duplicate')).acknowledge, undefined, 'accepted work is still deduplicated after completion');
  assert.deepEqual(tasks.map(task => task.id), ['occupied', 'accepted']);
});

test('repeated empty requests remain failures and never start or acknowledge work', async () => {
  let starts = 0;
  const call = new LiveCall({ append: () => undefined }, {
    async *run() { starts += 1; yield { type: 'done' }; },
  });
  const ctx = toolContext(call);
  const signal = new AbortController().signal;
  for (const callId of ['empty-1', 'empty-2']) {
    const output = await runLiveTool(ctx, { callId, name: 'start_task', args: { request: '   ' } }, signal);
    assert.deepEqual(output, { ok: false, error: 'There was no request to hand over.' });
  }
  assert.equal(starts, 0);
});

test('an active request stays deduplicated across utterances and can run again after it ends', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let starts = 0;
  const call = new LiveCall({ append: () => undefined }, {
    async *run() { starts += 1; await gate; yield { type: 'done' }; },
  });
  t.after(async () => { release(); call.cancelAll(); await call.whenIdle(); });
  const ctx = toolContext(call);
  const signal = new AbortController().signal;
  const ask = (callId: string, request = 'Check files') => runLiveTool(ctx, {
    callId, name: 'start_task', args: { request },
  }, signal) as Promise<Record<string, unknown>>;
  assert.equal((await ask('first')).acknowledge, true);
  ctx.activity.openTurn(false);
  assert.equal((await ask('active-duplicate', ' CHECK   files ')).acknowledge, undefined);
  assert.equal(starts, 1);
  release();
  await call.whenIdle();
  ctx.activity.openTurn(false);
  assert.equal((await ask('next-utterance')).acknowledge, true);
  await call.whenIdle();
  assert.equal(starts, 2);
});
