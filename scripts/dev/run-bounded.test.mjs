import assert from 'node:assert/strict';
import test from 'node:test';
import { runBounded } from './run-bounded.mjs';

test('preserves successful and failed command exit codes', async () => {
  assert.equal((await runBounded({ command: process.execPath, args: ['-e', 'process.exit(0)'], stdio: 'ignore' })).code, 0);
  assert.equal((await runBounded({ command: process.execPath, args: ['-e', 'process.exit(7)'], stdio: 'ignore' })).code, 7);
});

test('missing executable fails once instead of waiting for the deadline', async () => {
  const result = await runBounded({ command: '/definitely/missing/exec-command', timeoutMs: 10_000, stdio: 'ignore' });
  assert.equal(result.code, 127);
});

test('terminates a stalled process at its deadline', async () => {
  const started = Date.now();
  const result = await runBounded({
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    timeoutMs: 40,
    graceMs: 20,
    stdio: 'ignore',
  });
  assert.equal(result.code, 124);
  assert.ok(Date.now() - started < 2000);
});
