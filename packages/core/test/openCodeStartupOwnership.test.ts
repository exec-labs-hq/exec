import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdapterStartupCleanupError } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { OpenCodeStartupCleanupError, type OpenCodeConnection } from '../src/harness-host/transport/opencode.js';
import { request, withStub } from './openCodeCanvasFixture.js';

function connectionFixture() {
  let closeCalls = 0;
  let createFails = true;
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true }),
    attachMcp: async () => {},
    createSession: async () => {
      if (createFails) throw new Error('Owned fixture refuses session creation');
      return { id: 'native' };
    },
    getSession: async id => ({ id }),
    deleteSession: async () => {},
    listMessages: async () => [],
    listCommands: async () => [],
    listModels: async () => ({ providers: [], defaultModels: {} }),
    prompt: async () => {},
    command: async () => {},
    abort: async () => {},
    respondPermission: async () => {},
    events: async () => {},
    close: async () => {
      closeCalls += 1;
      if (closeCalls === 1) throw new Error('Owned fixture refuses its first cleanup');
    },
  };
  return {
    connection,
    closeCalls: () => closeCalls,
    admitCreation: () => { createFails = false; },
  };
}

async function cleanupFailure(run: () => Promise<unknown>): Promise<AdapterStartupCleanupError> {
  let failure: AdapterStartupCleanupError | undefined;
  await assert.rejects(run(), error => {
    assert.ok(error instanceof Error && 'cleanupSession' in error && 'cleanupAttempt' in error);
    failure = error as AdapterStartupCleanupError;
    return true;
  });
  assert.ok(failure);
  assert.equal(Object.getOwnPropertyDescriptor(failure, 'cleanupSession')?.enumerable, false);
  assert.equal(Object.getOwnPropertyDescriptor(failure, 'cleanupAttempt')?.enumerable, false);
  return failure;
}

test('failed adapter startup cleanup retains its exact session until explicit retry succeeds', async () => {
  await withStub(async () => {
    const f = connectionFixture();
    let acquisitions = 0;
    const adapter = new OpenCodeAdapter({ emit: () => {}, connectionFactory: async () => {
      acquisitions += 1;
      return f.connection;
    } });
    const ordinary = { ...request, sessionMode: undefined, mcpToken: undefined };
    const failure = await cleanupFailure(() => adapter.create(ordinary));
    await assert.rejects(failure.cleanupAttempt);
    assert.equal(f.closeCalls(), 1);
    await assert.rejects(adapter.create(ordinary));
    assert.equal(acquisitions, 1, 'duplicate startup cannot overwrite the retained owner');
    await adapter.close(failure.cleanupSession);
    assert.equal(f.closeCalls(), 2);
    f.admitCreation();
    const ready = await adapter.create(ordinary);
    try { assert.equal(acquisitions, 2); }
    finally { await adapter.close(ready.session); }
  });
});

test('transport cleanup failure transfers the same promise without a second adapter close', async () => {
  await withStub(async () => {
    const f = connectionFixture();
    const cleanupAttempt = f.connection.close();
    await assert.rejects(cleanupAttempt);
    let acquisitions = 0;
    const adapter = new OpenCodeAdapter({ emit: () => {}, connectionFactory: async () => {
      acquisitions += 1;
      if (acquisitions === 1) {
        throw new OpenCodeStartupCleanupError('Safe owned fixture startup failure.', f.connection, cleanupAttempt);
      }
      return f.connection;
    } });
    const ordinary = { ...request, sessionMode: undefined, mcpToken: undefined };
    const failure = await cleanupFailure(() => adapter.create(ordinary));
    assert.strictEqual(failure.cleanupAttempt, cleanupAttempt);
    assert.equal(f.closeCalls(), 1, 'transport failure must not start another close');
    await assert.rejects(adapter.create(ordinary));
    assert.equal(acquisitions, 1);
    await adapter.close(failure.cleanupSession);
    assert.equal(f.closeCalls(), 2);
    f.admitCreation();
    const ready = await adapter.create(ordinary);
    try { assert.equal(acquisitions, 2); }
    finally { await adapter.close(ready.session); }
  });
});
