import assert from 'node:assert/strict';
import test from 'node:test';
import { ChildExitError } from '../src/harness-host/transport/childExitOwner.js';
import { startCanvasBatch } from '../src/harness-host/mcp/canvasBatchProcess.js';
import { finiteChild, ticks, type Trigger } from './canvasChildExitFixture.js';

const never = { timeout: 30_000 };
const policy = { inactivityTimeoutMs: 10_000, hardTimeoutMs: 10_000, cancelGraceMs: 20, outputLimitBytes: 16 };

function start(exitOn: readonly Trigger[], extra: Partial<typeof policy> = {}, controller = new AbortController()) {
  const child = finiteChild(exitOn);
  const run = startCanvasBatch({
    command: 'x', args: [], cwd: '/tmp', env: { A: 'b' }, signal: controller.signal,
    policy: { ...policy, ...extra }, spawnFn: () => child as never,
  });
  return { child, run, controller };
}

test('a successful exit resolves with bounded tail output', never, async () => {
  const { child, run } = start([]);
  child.stdout.write('0123456789abcdefghijklmnop');
  await ticks();
  child.stop();
  const result = await run.done;
  assert.equal(result.terminalState, 'succeeded');
  assert.equal(result.stdout, 'abcdefghijklmnop');
  assert.equal(result.stdoutTruncated, true);
});

test('abort resolves cancelled only after the child exits, escalating to SIGKILL', never, async () => {
  const { child, run, controller } = start(['SIGKILL']);
  controller.abort();
  const result = await run.done;
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(result.terminalState, 'cancelled');
  assert.equal(child.alive, false);
});

test('a child that survives SIGKILL rejects with ChildExitError and stays owned', never, async () => {
  const { child, run, controller } = start([]);
  controller.abort();
  await assert.rejects(run.done, ChildExitError);
  assert.equal(child.alive, true);
  child.exitOn.add('SIGKILL');
  await run.owner.close();
  assert.equal(child.alive, false);
});

test('the hard deadline terminates the child and reports timed_out after exit', never, async () => {
  const { child, run } = start(['SIGTERM'], { hardTimeoutMs: 30 });
  const result = await run.done;
  assert.equal(result.terminalState, 'timed_out');
  assert.equal(result.timedOutBy, 'hard');
  assert.equal(child.alive, false);
});

test('inactivity terminates a silent child but output resets it', never, async () => {
  const { child, run } = start(['SIGTERM'], { inactivityTimeoutMs: 60 });
  const tick = setInterval(() => child.stdout.write('.'), 20);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(child.alive, true, 'output kept it alive');
  clearInterval(tick);
  const result = await run.done;
  assert.equal(result.timedOutBy, 'inactivity');
});

test('a failed spawn settles as failed', never, async () => {
  const child = finiteChild([]);
  const run = startCanvasBatch({ command: 'x', args: [], cwd: '/tmp', env: {}, signal: new AbortController().signal,
    policy, spawnFn: () => child as never });
  (child as { pid: unknown }).pid = undefined;
  child.emit('error', new Error('ENOENT'));
  const result = await run.done;
  assert.equal(result.terminalState, 'failed');
});
