/**
 * DRAFT (Pi core closure lane). Authored from source only; never executed by its author.
 *
 * Contract 12.7: a scoped Canvas owner is released only after the actual child exit is
 * observed. These entrypoint regressions use the existing options (`spawnFn`, the recorded
 * Codex handshake, the support fixture host) against the UNCHANGED private owners.
 * "RED" is claimed only after supervisor finite execution shows an assertion failure here;
 * a compiler error, missing module, fixture fault or zero-test run is not RED.
 *
 * Run (supervisor, one finite file):  cd packages/core && npx tsx --test test/canvasChildExitClosure.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './support/keepEventLoopAlive.js';
import { AdapterStartupCleanupError } from '../src/harness-host/adapter.js';
import { AcpChildProcess } from '../src/harness-host/transport/acp.js';
import { ChildProcessChannel } from '../src/harness-host/transport/childProcessChannel.js';
import { MAX_LF_RECORD_BYTES } from '../src/harness-host/transport/lfLineReader.js';
import {
  canvasRequest, codexFixture, finiteChild, ordinaryRequest, ticks, withCanvasEnvironment,
} from './canvasChildExitFixture.js';
import { line, openSession, setup } from './support/harnessTurnFixture.js';

const never = { timeout: 30_000 };

test('Canvas close is refused while its exact child lives; concurrent closes share one attempt; a manual retry confirms exit', never, async () => {
  await withCanvasEnvironment(async () => {
    const f = codexFixture(); // the child ignores every signal
    const ready = await f.adapter.create(canvasRequest());
    try {
      const settled = await Promise.allSettled([f.adapter.close(ready.session), f.adapter.close(ready.session)]);
      assert.deepEqual(settled.map((result) => result.status), ['rejected', 'rejected'],
        'close must not acknowledge while the actual child is alive');
      assert.equal(f.child.alive, true);
      assert.equal(f.child.signals.filter((signal) => signal === 'SIGKILL').length, 1,
        'concurrent closes share one physical attempt');
      assert.equal(f.spawns, 1, 'no replacement child is started');
      f.child.exitOn.add('SIGKILL'); // the child can now be reaped: manual retry only
      await f.adapter.close(ready.session);
      assert.equal(f.child.signalCode, 'SIGKILL');
      assert.equal(f.spawns, 1);
      await f.adapter.close(ready.session); // confirmed owner: idempotent no-op
    } finally { f.child.stop('SIGKILL'); }
  });
});

test('a logical event-ingestion failure does not release the Canvas owner before the child exits', never, async () => {
  await withCanvasEnvironment(async () => {
    const f = codexFixture(['SIGKILL']); // ignores the SIGTERM sent by the logical failure
    const ready = await f.adapter.create(canvasRequest());
    try {
      f.child.stdout.write('x'.repeat(MAX_LF_RECORD_BYTES + 1)); // logical exit, not physical
      await ticks();
      assert.deepEqual(f.child.signals, ['SIGTERM']);
      assert.equal(f.child.alive, true, 'precondition: the logical exit left the child running');
      await f.adapter.close(ready.session);
      assert.equal(f.child.signalCode, 'SIGKILL',
        'close after a logical exit must still own and finish the physical exit');
      assert.equal(f.spawns, 1);
    } finally { f.child.stop('SIGKILL'); }
  });
});

test('a failed Canvas startup retains the exact uncertain child owner for explicit cleanup', never, async () => {
  await withCanvasEnvironment(async () => {
    const f = codexFixture(); // the child ignores every signal
    f.replay.failMethods.set('thread/start', { code: -32000, message: 'refused' });
    let failure: AdapterStartupCleanupError | undefined;
    try {
      await assert.rejects(f.adapter.create(canvasRequest()), (error: unknown) => {
        assert.ok(error instanceof AdapterStartupCleanupError,
          'startup must hand the failed physical cleanup to the host');
        failure = error;
        return true;
      });
      assert.ok(failure);
      await assert.rejects(failure.cleanupAttempt);
      assert.equal(f.spawns, 1);
      f.child.exitOn.add('SIGKILL');
      await f.adapter.close(failure.cleanupSession);
      assert.equal(f.child.signalCode, 'SIGKILL');
    } finally { f.child.stop('SIGKILL'); }
  });
});

test('control: a healthy Canvas close sends no kill signal and starts exactly one child', never, async () => {
  await withCanvasEnvironment(async () => {
    const f = codexFixture(['stdin-end']);
    try {
      const ready = await f.adapter.create(canvasRequest());
      await f.adapter.close(ready.session);
      assert.equal(f.child.alive, false);
      assert.deepEqual(f.child.signals, []);
      assert.equal(f.spawns, 1);
    } finally { f.child.stop('SIGKILL'); }
  });
});

test('control: ordinary Codex close keeps its existing behavior with a child that never exits', never, async () => {
  await withCanvasEnvironment(async () => {
    const f = codexFixture();
    const ready = await f.adapter.create(ordinaryRequest());
    try {
      await f.adapter.close(ready.session); // resolves today and must continue to
      await f.adapter.close(ready.session);
      assert.deepEqual(f.child.signals, ['SIGKILL']);
      assert.equal(f.child.alive, true);
    } finally { f.child.stop('SIGKILL'); }
  });
});

test('control: default transport close still resolves after SIGKILL for ChildProcessChannel and after SIGTERM then SIGKILL for AcpChildProcess', never, async () => {
  const channelChild = finiteChild();
  const acpChild = finiteChild();
  try {
    const channel = new ChildProcessChannel({
      command: 'fixture-agent', cwd: '/tmp', logTag: 'fixture', log: () => {}, spawnFn: () => channelChild as never,
    });
    await channel.close(10);
    assert.deepEqual(channelChild.signals, ['SIGKILL']);
    const acp = new AcpChildProcess({
      command: 'fixture-acp-agent', args: [], cwd: '/tmp', logTag: 'fixture', log: () => {},
      spawnFn: () => acpChild as never,
    });
    await acp.close(10);
    assert.deepEqual(acpChild.signals, ['SIGTERM', 'SIGKILL']);
  } finally {
    channelChild.stop('SIGKILL');
    acpChild.stop('SIGKILL');
  }
});

test('control: the host retains its binding after a failed adapter close and a retry reaches the same adapter', async () => {
  const harness = setup();
  await openSession(harness);
  let attempts = 0;
  harness.adapter.close = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('the child is still running');
  };
  const closeBy = (id: string) => harness.host.handleLine(line({
    t: 'request', id, payload: { op: 'session.close', sessionId: 'conversation-1' },
  }));
  const acknowledged = (id: string) => harness.frames.some((frame) => frame.t === 'response' && frame.id === id && frame.ok);
  await closeBy('close-a');
  assert.equal(acknowledged('close-a'), false, 'a failed adapter close must not be acknowledged');
  await closeBy('close-b');
  assert.equal(acknowledged('close-b'), true);
  assert.equal(attempts, 2, 'the retry must reach the adapter once');
  await closeBy('close-c');
  assert.equal(attempts, 2, 'a confirmed close is not repeated');
});
