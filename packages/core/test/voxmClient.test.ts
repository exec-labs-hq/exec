/**
 * VoxmClient tests — drive the client against a fake `voxm` child process
 * (no real binary spawned). Cross-checks the NDJSON request/response shapes
 * against what `packages/memory/voxm/src/protocol.rs` actually speaks (see
 * the Rust-side protocol smoke test in that package for the mirror image).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoxmClient, type VoxmChildLike } from '../src/memory/voxmClient.js';

type Sent = Record<string, unknown>;

class FakeVoxm implements VoxmChildLike {
  received: Sent[] = [];
  private stdoutListeners: Array<(chunk: Buffer) => void> = [];
  private exitListeners: Array<(code: number | null, signal: string | null) => void> = [];
  /** Override to script custom responses; default: auto-ack by request type. */
  onRequest: ((req: Sent) => Sent | Sent[] | null) | null = null;

  stdin = {
    write: (data: string): boolean => {
      const line = data.trim();
      if (!line) return true;
      const req = JSON.parse(line) as Sent;
      this.received.push(req);
      const resp = this.onRequest ? this.onRequest(req) : defaultResponse(req);
      if (resp) {
        for (const r of Array.isArray(resp) ? resp : [resp]) this.pushLine(r);
      }
      return true;
    },
  };

  stdout = {
    on: (_event: 'data', listener: (chunk: Buffer) => void): void => {
      this.stdoutListeners.push(listener);
    },
  };

  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  on(event: string, listener: (...args: any[]) => void): void {
    if (event === 'exit') this.exitListeners.push(listener as any);
  }

  kill(): boolean {
    for (const l of this.exitListeners) l(0, null);
    return true;
  }

  sendReady(): void {
    this.pushLine({ t: 'ready', v: 1 });
  }

  simulateExit(): void {
    for (const l of this.exitListeners) l(1, null);
  }

  private pushLine(msg: Sent): void {
    const line = Buffer.from(JSON.stringify(msg) + '\n');
    for (const l of this.stdoutListeners) l(line);
  }
}

function defaultResponse(req: Sent): Sent | null {
  switch (req.t) {
    case 'search':
      return { t: 'result', id: req.id, hits: [], latencyMs: 1 };
    case 'open':
      return { t: 'open_result', id: req.id, text: 'opened' };
    case 'get':
      return { t: 'get_result', id: req.id, node: null };
    case 'list':
      return { t: 'list_result', id: req.id, nodes: [] };
    case 'create':
    case 'update':
    case 'pin':
      return {
        t: 'node_result',
        id: req.id,
        node: {
          id: 'm1',
          kind: 'fact',
          text: 'typed memory',
          createdAt: 1,
          updatedAt: 1,
          source: { kind: 'user' },
          scope: { kind: 'user', userId: 'u1' },
          entities: [],
          tags: [],
          importance: 0.5,
          refs: [],
          provenance: {},
        },
      };
    case 'code_search':
      return { t: 'code_result', id: req.id, refs: [], latencyMs: 1 };
    case 'delete':
    case 'write':
    case 'forget':
    case 'prefetch':
      return { t: 'ack', id: req.id };
    case 'index_workspace':
      return { t: 'index_ack', id: req.id, indexed: 3 };
    case 'standing_context':
    case 'consume_prefetch':
      return { t: 'result', id: req.id, hits: [], latencyMs: 1 };
    default:
      return null;
  }
}

async function connected(): Promise<{ client: VoxmClient; fake: FakeVoxm }> {
  const fake = new FakeVoxm();
  const client = new VoxmClient({
    dataDir: '/tmp/voxm-test',
    binaryPath: 'voxm',
    spawnFn: () => fake,
  });
  const startP = client.start();
  fake.sendReady();
  await startP;
  return { client, fake };
}

test('start() resolves once the fake process sends ready', async () => {
  const { client } = await connected();
  assert.equal(client.ready, true);
});

test('start() rejects on handshake timeout when ready never arrives', async () => {
  const fake = new FakeVoxm();
  const client = new VoxmClient({
    dataDir: '/tmp/voxm-test',
    binaryPath: 'voxm',
    spawnFn: () => fake,
    handshakeTimeoutMs: 20,
  });
  await assert.rejects(client.start(), /timeout/);
});

test('search sends a well-formed request and resolves with hits', async () => {
  const { client, fake } = await connected();
  fake.onRequest = (req) => ({
    t: 'result',
    id: req.id,
    hits: [{ id: 'm1', kind: 'fact', text: 'x', score: 1, source: { kind: 'user' }, scope: { kind: 'user', userId: 'u1' }, entities: [], tags: [], refs: [], provenance: {} }],
    latencyMs: 2,
  });
  const hits = await client.search({ query: 'payment retry' });
  assert.equal(hits.length, 1);
  assert.equal(fake.received[0].t, 'search');
  assert.equal(fake.received[0].query, 'payment retry');
});

test('enqueueWrite/forget/prefetch resolve on ack', async () => {
  const { client } = await connected();
  await client.enqueueWrite({
    id: 'w1',
    priority: 'low',
    node: {
      kind: 'trace',
      text: 'x',
      source: { kind: 'agent' },
      scope: { kind: 'user', userId: 'u1' },
      entities: [],
      tags: [],
      importance: 0,
      refs: [],
      provenance: {},
    },
  });
  await client.forget('m1');
  await client.prefetch({ partial: 'x', epoch: 1, scope: { kind: 'user', userId: 'u1' } });
});

test('CRUD methods send typed maintenance requests', async () => {
  const { client, fake } = await connected();
  const node = {
    kind: 'fact' as const,
    text: 'typed memory',
    source: { kind: 'user' as const },
    scope: { kind: 'user' as const, userId: 'u1' },
    entities: [],
    tags: [],
    importance: 0.5,
    refs: [],
    provenance: {},
  };

  await client.create({ node });
  await client.get('m1');
  await client.list({ filters: { kinds: ['fact'] }, limit: 8 });
  await client.update('m1', { text: 'updated', tags: ['reviewed'] });
  await client.setPinned('m1', true);
  await client.delete('m1');

  assert.deepEqual(
    fake.received.map((r) => r.t),
    ['create', 'get', 'list', 'update', 'pin', 'delete'],
  );
  assert.equal(fake.received[3].target, 'm1');
  assert.deepEqual(fake.received[3].patch, { text: 'updated', tags: ['reviewed'] });
});

test('indexWorkspace resolves with the indexed file count', async () => {
  const { client } = await connected();
  const count = await client.indexWorkspace('ws1', '/tmp/repo');
  assert.equal(count, 3);
});

test('a rejected request surfaces the engine error message', async () => {
  const { client, fake } = await connected();
  fake.onRequest = (req) => ({ t: 'error', id: req.id, message: 'boom' });
  await assert.rejects(client.search({ query: 'x' }), /boom/);
});

test('process exit rejects in-flight requests and flips ready to false', async () => {
  const { client, fake } = await connected();
  fake.onRequest = () => null; // never respond — request stays pending
  const pending = client.search({ query: 'x' });
  fake.simulateExit();
  await assert.rejects(pending);
  assert.equal(client.ready, false);
});

test('calling any method before ready rejects instead of hanging', async () => {
  const fake = new FakeVoxm();
  const client = new VoxmClient({ dataDir: '/tmp/voxm-test', binaryPath: 'voxm', spawnFn: () => fake });
  await assert.rejects(client.search({ query: 'x' }), /not ready/);
});
