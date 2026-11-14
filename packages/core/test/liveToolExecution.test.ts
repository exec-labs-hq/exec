import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolExecution } from '../src/voice/live/ToolExecution.js';

const invocation = { callId: 'call', name: 'list_options', args: {} };

test('timeout aborts the runner and returns a safe failure even when the runner never settles', async () => {
  let signal!: AbortSignal;
  const execution = new ToolExecution();
  const result = await execution.run((_call, current) => {
    signal = current;
    return new Promise(() => undefined);
  }, invocation, null, new AbortController().signal, 5);
  assert.equal(signal.aborted, true);
  assert.deepEqual(result, { ok: false, output: '{"ok":false,"error":"That took too long."}' });
});

test('parent cancellation settles a runner that ignores its abort signal', async () => {
  const parent = new AbortController();
  const execution = new ToolExecution();
  const work = execution.run(() => new Promise(() => undefined), invocation, null, parent.signal, 15_000);
  parent.abort();
  assert.equal(await work, null);
});

test('an absent tool result retains successful completion semantics', async () => {
  for (const result of [undefined, null]) {
    assert.deepEqual(await new ToolExecution().run(async () => result, invocation, null, new AbortController().signal, 50), {
      ok: true, output: '{"ok":true}',
    });
  }
});

test('a cancelled execution never calls the runner, and exceptions never expose their detail', async () => {
  const cancelled = new ToolExecution();
  cancelled.cancel();
  assert.equal(await cancelled.run(async () => assert.fail('must not run'), invocation, null, new AbortController().signal, 50), null);
  assert.deepEqual(await new ToolExecution().run(async () => { throw new Error('private path'); }, invocation, null, new AbortController().signal, 50), {
    ok: false, output: '{"ok":false,"error":"That did not work."}',
  });
});
