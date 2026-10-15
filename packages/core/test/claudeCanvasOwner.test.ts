import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { AdapterStartupCleanupError } from '../src/harness-host/adapter.js';
import { capability, ownerFixture } from './claudeCanvasOwnerFixture.js';

for (const mode of ['preflight', 'attachment'] as const) {
  test(`Claude bounds a blocked ${mode} and refuses a canceled late spawn`, async context => {
    const f = await ownerFixture(mode);
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
      const starting = f.adapter.create(f.request);
      const refusal = assert.rejects(starting, error => {
        assert.ok(error instanceof Error && !error.message.includes(capability));
        return true;
      });
      await f.entered;
      context.mock.timers.tick(15_000);
      await Promise.race([refusal, setImmediate().then(() => {
        throw new Error('Canceled setup did not settle after its owning deadline');
      })]);
      assert.ok(f.closeCalls() >= 1);
      assert.throws(() => f.options()!.spawnClaudeCodeProcess!({ command: process.execPath, args: [],
        cwd: f.request.worktreePath, env: {}, signal: new AbortController().signal }));
      assert.equal(f.children.length, 0);
    } finally { context.mock.timers.reset(); await f.cleanup(); }
  });
}

test('Claude never publishes ready after init was followed by an ended stream', async () => {
  const f = await ownerFixture('ended');
  try {
    await assert.rejects(f.adapter.create(f.request));
    assert.ok(f.closeCalls() >= 1);
  } finally { await f.cleanup(); }
});

test('factory failure after actual spawn closes the retained physical child before returning', { timeout: 15_000 }, async () => {
  const f = await ownerFixture('factory');
  try {
    await assert.rejects(f.adapter.create(f.request), error => {
      assert.ok(error instanceof Error && !error.message.includes(capability));
      return true;
    });
    assert.equal(f.children.length, 1);
    assert.ok(f.children[0].child.exitCode !== null || f.children[0].child.signalCode !== null);
  } finally { await f.cleanup(); }
});

test('uncertain Claude child cleanup retains exact ownership for one later retry', { timeout: 20_000 }, async () => {
  const f = await ownerFixture('uncertain');
  try {
    const ready = await f.adapter.create(f.request);
    await assert.rejects(f.adapter.close(ready.session));
    assert.equal(f.children[0].child.exitCode, null);
    assert.equal(f.children[0].child.signalCode, null);
    await assert.rejects(f.adapter.create(f.request));
    assert.equal(f.children.length, 1);
    await f.adapter.close(ready.session);
    await f.children[0].exited;
    assert.equal(f.children[0].child.signalCode, 'SIGKILL');
  } finally { await f.cleanup(); }
});

test('failed factory cleanup transfers its original attempt as cleanup-only state', { timeout: 20_000 }, async () => {
  const f = await ownerFixture('factory-uncertain');
  try {
    let failure: AdapterStartupCleanupError | undefined;
    await assert.rejects(f.adapter.create(f.request), error => {
      assert.ok(error instanceof Error && 'cleanupSession' in error && 'cleanupAttempt' in error);
      assert.ok(!error.message.includes(capability));
      failure = error as AdapterStartupCleanupError;
      return true;
    });
    assert.ok(failure);
    assert.equal(f.children.length, 1);
    assert.equal(f.children[0].child.signalCode, null);
    assert.equal(Object.getOwnPropertyDescriptor(failure, 'cleanupSession')?.enumerable, false);
    assert.equal(Object.getOwnPropertyDescriptor(failure, 'cleanupAttempt')?.enumerable, false);
    await assert.rejects(failure.cleanupAttempt);
    await assert.rejects(f.adapter.create(f.request));
    assert.equal(f.children.length, 1);
    await f.adapter.close(failure.cleanupSession);
    await f.children[0].exited;
    assert.equal(f.children[0].child.signalCode, 'SIGKILL');
  } finally { await f.cleanup(); }
});

test('scoped Claude interrupt, effort and stream failures expose no request capability', async context => {
  const f = await ownerFixture('ready');
  const diagnostics: string[] = [];
  context.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    diagnostics.push(String(chunk));
    return true;
  });
  try {
    const ready = await f.adapter.create(f.request);
    f.failInterrupt();
    await assert.rejects(f.adapter.interrupt(ready.session), error => {
      assert.ok(error instanceof Error && !error.message.includes(capability));
      return true;
    });
    f.failEffort();
    await f.adapter.send(ready.session, 'exact task text', { execTurnId: 'owned-turn', effort: 'high' });
    f.failStream();
    await setImmediate();
    assert.ok(!diagnostics.join('\n').includes(capability));
    assert.ok(!JSON.stringify(f.events).includes(capability));
    await f.adapter.close(ready.session);
  } finally { context.mock.restoreAll(); await f.cleanup(); }
});

test('a no-init ended stream observes native confirmation failure before awaiting controls', async context => {
  const f = await ownerFixture('no-init');
  const failures: unknown[] = [];
  const onUnhandled = (error: unknown) => { failures.push(error); };
  process.on('unhandledRejection', onUnhandled);
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const starting = f.adapter.create(f.request);
    const refusal = assert.rejects(starting);
    await f.entered;
    await setImmediate();
    assert.deepEqual(failures, [], 'native confirmation rejection is observed before late wait');
    context.mock.timers.tick(15_000);
    await Promise.race([refusal, setImmediate().then(() => {
      throw new Error('Ended setup did not release its blocked controls');
    })]);
  } finally {
    context.mock.timers.reset();
    await f.cleanup();
    process.off('unhandledRejection', onUnhandled);
  }
});

for (const canvas of [true, false]) {
  test(`old Claude cleanup cannot close a same-id ${canvas ? 'Canvas' : 'ordinary'} replacement`, async () => {
    const f = await ownerFixture('ready');
    const request = canvas ? f.request : { ...f.request, sessionMode: undefined, mcpToken: undefined };
    try {
      const old = await f.adapter.create(f.request);
      await f.adapter.close(old.session);
      const current = await f.adapter.create(request);
      try {
        const closeCalls = f.closeCalls();
        await f.adapter.close(old.session);
        assert.equal(f.closeCalls(), closeCalls);
        await f.adapter.send(current.session, 'exact replacement task');
      } finally { await f.adapter.close(current.session); }
    } finally { await f.cleanup(); }
  });
}
