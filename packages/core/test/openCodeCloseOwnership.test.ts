import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenCodeServer } from '../src/harness-host/transport/opencode.js';
import type { OpenCodeStartupCleanupError } from '../src/harness-host/transport/opencode.js';
import { ownedServerFixture } from './openCodeOwnedChildFixture.js';

// A failed close tells the caller to close again. After a real SIGKILL the kernel finishes the
// exit, but a busy machine can take longer than the transport's 500ms confirmation window, so
// retry the way a caller would. A close that never succeeds still fails the test.
async function closeUntilStopped(close: () => Promise<void>, attempts = 5): Promise<void> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await close(); } catch (error) { last = error; }
  }
  throw last;
}

test('real OpenCode owner refuses false close success and permits an exact later cleanup retry', { timeout: 15_000 }, async () => {
  const f = await ownedServerFixture();
  let closing: Promise<void> | undefined;
  try {
    const server = await OpenCodeServer.start(f.options);
    const child = f.children[0].child;
    const beforeListeners = child.listenerCount('exit');
    closing = server.close();
    assert.strictEqual(server.close(), closing, 'concurrent closes share the actual attempt');
    await assert.rejects(closing, /did not stop/);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    assert.equal(child.listenerCount('exit'), beforeListeners);
    await closeUntilStopped(() => server.close());
    await f.children[0].exited;
    assert.equal(child.signalCode, 'SIGKILL');
    assert.equal(f.children.length, 1);
    await server.close();
  } finally {
    await f.cleanup();
    await closing?.catch(() => undefined);
  }
});

test('unhealthy startup retains its exact failed-close owner instead of launching another child', { timeout: 20_000 }, async () => {
  const f = await ownedServerFixture(false);
  try {
    let failure: OpenCodeStartupCleanupError | undefined;
    await assert.rejects(OpenCodeServer.start(f.options), error => {
      assert.ok(error instanceof Error && 'cleanupConnection' in error && 'cleanupAttempt' in error);
      failure = error as OpenCodeStartupCleanupError;
      return true;
    });
    assert.ok(failure);
    assert.equal(f.children.length, 1);
    assert.equal(f.children[0].child.signalCode, null);
    assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(failure)), 'cleanupConnection'), false);
    await assert.rejects(failure.cleanupAttempt);
    await closeUntilStopped(() => failure!.cleanupConnection.close());
    await f.children[0].exited;
    assert.equal(f.children[0].child.signalCode, 'SIGKILL');
  } finally { await f.cleanup(); }
});
