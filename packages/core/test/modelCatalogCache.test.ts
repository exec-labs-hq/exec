/**
 * Unit tests for `HarnessModelCatalogCache` and `HarnessHost` `models.list` +
 * concurrent `inventory.refresh` deduplication.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { HarnessHost } from '../src/harness-host/host.js';
import { HarnessModelCatalogCache } from '../src/harness-host/modelCatalogCache.js';
import { OmpAdapter } from '../src/harness-host/packs/omp/index.js';
import type { HarnessHostToHost, ModelsListResult } from '../src/harness-host/protocol.js';

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

test('HarnessModelCatalogCache enforces TTL expiry, maxEntries eviction, and generation-safe invalidation', async () => {
  const cache = new HarnessModelCatalogCache(500, 2);
  cache.set('a', '/wt', [{ id: 'm-a', displayName: 'A', isDefault: true }], 100);
  cache.set('b', '/wt', [{ id: 'm-b', displayName: 'B', isDefault: true }], 100);
  cache.set('c', '/wt', [{ id: 'm-c', displayName: 'C', isDefault: true }], 100);

  assert.equal(cache.get('a', '/wt', 200), undefined, 'oldest entry evicted past maxEntries');
  assert.equal(cache.get('b', '/wt', 200)?.[0]?.id, 'm-b');
  assert.equal(cache.get('b', '/wt', 700), undefined, 'entry expires after TTL');

  const gate = deferred<void>();
  const inflight = cache.getOrLoad(
    'omp',
    '/wt',
    async () => {
      await gate.promise;
      return [{ id: 'stale-model', displayName: 'Stale', isDefault: true }];
    },
    1_000,
  );
  cache.invalidate('omp');
  gate.resolve();
  const loaded = await inflight;
  assert.equal(loaded[0]?.id, 'stale-model');
  assert.equal(cache.get('omp', '/wt', 1_000), undefined, 'invalidated in-flight load does not repopulate cache');
});

test('HarnessHost caches models.list, coalesces concurrent inventory.refresh, and invalidates on configuration.probe', async () => {
  let createCalls = 0;
  let detectCalls = 0;
  let detectGate: Deferred | null = deferred();
  const frames: HarnessHostToHost[] = [];

  const omp = new OmpAdapter({
    emit: () => undefined,
    detectFn: async () => {
      detectCalls += 1;
      if (detectGate) await detectGate.promise;
      return { installed: true, version: '18.18.6', configPath: '/tmp/omp.yml', configPresent: true };
    },
    connectionFactory: async () => {
      createCalls += 1;
      return {
        client: {
          newSession: async () => ({
            sessionId: `omp-${createCalls}`,
            configOptions: [{
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'anthropic/claude-sonnet-4-5',
              options: [{ value: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
            }],
          }),
          resumeSession: async () => ({}),
          prompt: async () => ({ stopReason: 'end_turn' as const }),
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });

  const nowMs = 1_000;
  const host = new HarnessHost({
    hostVersion: 'test',
    adapters: [omp],
    now: () => nowMs,
    transport: { send: (frame) => { frames.push(frame); }, log: () => undefined },
  });

  const invA = host.handleLine(JSON.stringify({ t: 'request', id: 'inv-a', payload: { op: 'inventory.refresh' } }));
  const invB = host.handleLine(JSON.stringify({ t: 'request', id: 'inv-b', payload: { op: 'inventory.refresh' } }));
  detectGate.resolve();
  detectGate = null;
  await Promise.all([invA, invB]);
  assert.equal(detectCalls, 1, 'concurrent bulk inventory.refresh coalesces into one probe');

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'm-1',
    payload: { op: 'models.list', harnessId: 'omp', threadId: 't1', worktreePath: '/tmp/wt' },
  }));
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'm-2',
    payload: { op: 'models.list', harnessId: 'omp', threadId: 't1', worktreePath: '/tmp/wt' },
  }));
  assert.equal(createCalls, 1, 'second models.list hits the TTL cache without spawning a session');

  const secondModelsResp = frames.find((f) => f.t === 'response' && f.id === 'm-2' && f.ok);
  assert.ok(secondModelsResp && secondModelsResp.t === 'response' && secondModelsResp.ok);
  assert.equal((secondModelsResp.payload as ModelsListResult).models[0]?.id, 'anthropic/claude-sonnet-4-5');

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'probe-1',
    payload: { op: 'configuration.probe', harnessId: 'omp', targetId: 'executable_path' },
  }));
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'm-3',
    payload: { op: 'models.list', harnessId: 'omp', threadId: 't1', worktreePath: '/tmp/wt' },
  }));
  assert.equal(createCalls, 2, 'configuration.probe invalidates the model catalog cache');
});

test('REV-009: catalog cache and single-flight are keyed by harness and worktree; invalidate(harness) clears every worktree', async () => {
  const cache = new HarnessModelCatalogCache();
  const model = (id: string) => [{ id, displayName: id, isDefault: true }];
  cache.set('omp', '/wt/a', model('a'), 100);
  assert.equal(cache.get('omp', '/wt/b', 100), undefined, 'a different worktree never reuses the entry');
  cache.set('omp', '/wt/b', model('b'), 100);
  cache.set('pi', '/wt/a', model('pi-a'), 100);
  cache.invalidate('omp');
  assert.equal(cache.get('omp', '/wt/a', 100), undefined);
  assert.equal(cache.get('omp', '/wt/b', 100), undefined);
  assert.equal(cache.get('pi', '/wt/a', 100)?.[0]?.id, 'pi-a', 'other harnesses survive');

  let loads = 0;
  const gate = deferred<void>();
  const loader = (id: string) => async () => { loads += 1; await gate.promise; return model(id); };
  const a = cache.getOrLoad('omp', '/wt/a', loader('a'), 200);
  const b = cache.getOrLoad('omp', '/wt/b', loader('b'), 200);
  gate.resolve();
  assert.equal((await a)[0]?.id, 'a');
  assert.equal((await b)[0]?.id, 'b');
  assert.equal(loads, 2, 'concurrent loads for different worktrees are separate flights');
});

test('REV-009: models.list reuses a live bound session only for the matching worktree', async () => {
  let createCalls = 0;
  const frames: HarnessHostToHost[] = [];
  const omp = new OmpAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '18.18.6', configPath: '/tmp/omp.yml', configPresent: true }),
    connectionFactory: async (request) => {
      createCalls += 1;
      const id = request.worktreePath.endsWith('a') ? 'model-a' : 'model-b';
      return {
        client: {
          newSession: async () => ({
            sessionId: `omp-${createCalls}`,
            configOptions: [{
              id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: id,
              options: [{ value: id, name: id }],
            }],
          }),
          resumeSession: async () => ({}),
          prompt: async () => ({ stopReason: 'end_turn' as const }),
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });
  const host = new HarnessHost({
    hostVersion: 'test', adapters: [omp], now: () => 1_000,
    transport: { send: (frame) => { frames.push(frame); }, log: () => undefined },
  });
  await host.handleLine(JSON.stringify({ t: 'hello', v: 1 }));
  await host.handleLine(JSON.stringify({ t: 'request', id: 'c', payload: {
    op: 'session.create', harnessId: 'omp', sessionId: 's-a', threadId: 't-a',
    worktreePath: '/tmp/wt-a', transcriptProtocol: 'v2',
  } }));
  const list = async (id: string, worktreePath: string): Promise<string | undefined> => {
    await host.handleLine(JSON.stringify({ t: 'request', id, payload: {
      op: 'models.list', harnessId: 'omp', threadId: 't-x', worktreePath,
    } }));
    const frame = frames.find((f) => f.t === 'response' && f.id === id);
    assert.ok(frame && frame.t === 'response' && frame.ok, `${id} succeeds`);
    return (frame.payload as ModelsListResult).models[0]?.id;
  };
  assert.equal(await list('m-a', '/tmp/wt-a'), 'model-a');
  assert.equal(await list('m-b', '/tmp/wt-b'), 'model-b', 'other worktree is not served the bound session catalog');
});
