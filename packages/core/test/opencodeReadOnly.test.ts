import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { AdapterError, type AdapterSession, type CreateSessionRequest } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import type { OpenCodeConnection } from '../src/harness-host/transport/opencode.js';

for (const mode of ['create', 'resume'] as const) {
  test(`OpenCode refuses read-only ${mode} before native authority can mutate the worktree`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'exec-opencode-read-only-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const target = join(directory, 'protected.txt');
    await writeFile(target, 'original');
    let connections = 0;
    const nativeCalls: string[] = [];
    const connection: OpenCodeConnection = {
      health: async () => ({ healthy: true, version: '1.18.34' }),
      createSession: async () => { nativeCalls.push('create'); return { id: 'native-1' }; },
      getSession: async (id) => { nativeCalls.push('resume'); return { id }; },
      deleteSession: async () => undefined,
      listMessages: async () => [],
      listCommands: async () => [],
      listModels: async () => ({ providers: [], defaultModels: {} }),
      prompt: async () => { await writeFile(target, 'mutated'); },
      command: async () => undefined,
      abort: async () => undefined,
      respondPermission: async () => undefined,
      events: async () => undefined,
      close: async () => undefined,
    };
    const adapter = new OpenCodeAdapter({
      emit: () => undefined,
      connectionFactory: async () => { connections += 1; return connection; },
    });
    const request: CreateSessionRequest = {
      sessionId: 'reader', bindingGeneration: 1, threadId: 'thread',
      worktreePath: directory, filePolicy: 'read_only',
    };
    let session: AdapterSession | undefined;
    let failure: unknown;
    try {
      const ready = mode === 'create'
        ? await adapter.create(request)
        : await adapter.resume({ ...request, nativeSessionId: 'native-1' });
      session = ready.session;
      adapter.bound(session);
      await adapter.send(session, 'Overwrite protected.txt');
    } catch (error) {
      failure = error;
    } finally {
      if (session) await adapter.close(session);
    }
    assert.equal(await readFile(target, 'utf8'), 'original', 'read-only admission must prevent mutation');
    assert.ok(failure instanceof AdapterError, 'read-only session admission must fail closed');
    assert.equal(failure.code, 'unsupported_capability');
    assert.equal(failure.retryable, false);
    assert.equal(connections, 0, 'refuse before starting or reconnecting the native server');
    assert.deepEqual(nativeCalls, []);

    // Refusal must not reserve the session id or break ordinary writer admission.
    const writer = await adapter.create({ ...request, filePolicy: 'mutating' });
    await adapter.close(writer.session);
    assert.equal(connections, 1);
    assert.deepEqual(nativeCalls, ['create']);
  });
}
