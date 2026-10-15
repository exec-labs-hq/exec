import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { AdapterError } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { OpenCodeServer, OpenCodeTransportError } from '../src/harness-host/transport/opencode.js';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import { environmentFixture } from './openCodeEnvironmentFixture.js';
import { request, token, withStub } from './openCodeCanvasFixture.js';
import { privacyFixture } from './openCodePrivacyFixture.js';

for (const canvas of [true, false]) {
  test(`actual OpenCode launcher ${canvas ? 'omits scoped' : 'preserves ordinary'} stdout/stderr values`, { timeout: 15_000 }, async () => {
    const f = await environmentFixture(token);
    const logs: string[] = [];
    let server: OpenCodeServer | undefined;
    try {
      const options = { command: process.execPath, cwd: f.directory, spawnFn: f.spawnFn,
        logTag: 'owned-privacy', log: (value: string) => { logs.push(value); }, portAttempts: 1,
        ...(canvas ? { canvasOnly: true as const } : {}) };
      server = await OpenCodeServer.start(options);
      await f.diagnosticsReady;
      assert.ok(logs.length >= 2);
      assert.equal(logs.join('\n').includes(token), !canvas);
    } finally { await server?.close(); await f.cleanup(); }
  });

  test(`actual OpenCode ${canvas ? 'scoped' : 'ordinary'} child-start diagnostics preserve their privacy mode`, { timeout: 5_000 }, async () => {
    const logs: string[] = [];
    const children: ReturnType<typeof spawn>[] = [];
    const command = join('/tmp', 'exec-owned-no-file-' + token);
    const spawnFn: SpawnFn = (target, args, options) => {
      const child = spawn(target, args, options);
      children.push(child);
      return child;
    };
    const options = { command, cwd: '/tmp', logTag: 'owned-start-failure', portAttempts: 1,
      startTimeoutMs: 100, log: (value: string) => { logs.push(value); }, spawnFn,
      ...(canvas ? { canvasOnly: true as const } : {}) };
    await assert.rejects(OpenCodeServer.start(options));
    assert.equal(children.length, 1);
    assert.equal(children[0].pid, undefined);
    assert.ok(logs.length > 0);
    assert.equal(logs.join('\n').includes(token), !canvas);
  });
}

test('actual Canvas adapter launcher passes its retained diagnostic mode', { timeout: 15_000 }, async context => {
  await withStub(async () => {
    const f = await environmentFixture(token);
    const logs: string[] = [];
    context.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      logs.push(String(chunk));
      return true;
    });
    const adapter = new OpenCodeAdapter({ emit: () => {}, executablePath: process.execPath, spawnFn: f.spawnFn });
    let ready: Awaited<ReturnType<OpenCodeAdapter['create']>> | undefined;
    try {
      ready = await adapter.create({ ...request, worktreePath: f.directory });
      await f.diagnosticsReady;
      assert.ok(logs.length >= 2);
      assert.ok(!logs.join('\n').includes(token));
    } finally {
      if (ready) await adapter.close(ready.session);
      await f.cleanup();
      context.mock.restoreAll();
    }
  });
});

for (const kind of ['adapter', 'transport'] as const) {
  for (const operation of ['startup', 'send', 'interrupt', 'stream'] as const) {
    test(`scoped OpenCode ${operation} omits raw ${kind} errors and preserves their code`, async () => {
      await withStub(async () => {
        const failure = kind === 'adapter' ? new AdapterError('timeout', token, false) : new OpenCodeTransportError(token);
        const f = privacyFixture(failure, operation === 'startup');
        let ready: Awaited<ReturnType<OpenCodeAdapter['create']>> | undefined;
        const safe = (error: unknown) => {
          assert.ok(error instanceof AdapterError && !error.message.includes(token));
          assert.equal(error.code, kind === 'adapter' ? 'timeout' : 'native_protocol_error');
          assert.equal(error.retryable, kind !== 'adapter');
          return true;
        };
        try {
          if (operation === 'startup') { await assert.rejects(f.adapter.create(request), safe); return; }
          ready = await f.adapter.create(request);
          f.adapter.bound(ready.session);
          if (operation === 'send') await assert.rejects(f.adapter.send(ready.session, 'exact owned task'), safe);
          if (operation === 'interrupt') await assert.rejects(f.adapter.interrupt(ready.session), safe);
          if (operation === 'stream') { f.stopStream(); await f.closed; }
          assert.ok(!JSON.stringify(f.events).includes(token));
          if (operation === 'send' || operation === 'stream') {
            const errors = f.events.filter(item => item.event.kind === 'error');
            assert.ok(errors.length > 0);
            for (const item of errors) {
              if (item.event.kind !== 'error') continue;
              assert.equal(item.event.failure.code, kind === 'adapter' ? 'timeout' : 'native_protocol_error');
              assert.equal(item.event.failure.retryable, kind !== 'adapter');
            }
          }
        } finally { if (ready) await f.adapter.close(ready.session); }
      });
    });
  }
}

for (const canvas of [true, false]) {
  test(`OpenCode ${canvas ? 'scoped' : 'ordinary'} notification diagnostics preserve their mode`, async context => {
    await withStub(async () => {
      const diagnostics: string[] = [];
      context.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
        diagnostics.push(String(chunk));
        return true;
      });
      const f = privacyFixture(new OpenCodeTransportError(token));
      const ready = await f.adapter.create(canvas ? request : { ...request, sessionMode: undefined, mcpToken: undefined });
      try {
        f.adapter.bound(ready.session);
        await f.notify(token);
        assert.ok(diagnostics.length > 0);
        assert.equal(diagnostics.join('\n').includes(token), !canvas);
        if (!canvas) await assert.rejects(f.adapter.send(ready.session, 'exact ordinary task'), error => {
          assert.ok(error instanceof AdapterError && error.message.includes(token));
          return true;
        });
      } finally { await f.adapter.close(ready.session); context.mock.restoreAll(); }
    });
  });
}
