/**
 * ExecmClient tests - drive the client against a fake `execm` child process
 * (no real binary spawned). Cross-checks the NDJSON request/response shapes
 * against what `packages/memory/execm/src/protocol.rs` actually speaks (see
 * the Rust-side protocol smoke test in that package for the mirror image).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExecmClient, type ExecmChildLike } from '../src/memory/execmClient.js';

type Sent = Record<string, unknown>;

class FakeExecm implements ExecmChildLike {
  pid = 4343;
  received: Sent[] = [];
  /** Number of times the client escalated to terminating this process. */
  kills = 0;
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
    this.kills += 1;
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

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function connected(
  options: { requestTimeoutMs?: number; cancelGraceMs?: number } = {},
): Promise<{ client: ExecmClient; fake: FakeExecm }> {
  const fake = new FakeExecm();
  const client = new ExecmClient({
    dataDir: '/tmp/execm-test',
    binaryPath: 'execm',
    spawnFn: () => fake,
    requestTimeoutMs: options.requestTimeoutMs,
    cancelGraceMs: options.cancelGraceMs,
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
  const fake = new FakeExecm();
  const client = new ExecmClient({
    dataDir: '/tmp/execm-test',
    binaryPath: 'execm',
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

test('ordinary requests time out and send a cancellation hint', async () => {
  const { client, fake } = await connected({ requestTimeoutMs: 20 });
  fake.onRequest = () => null;
  await assert.rejects(client.search({ query: 'stall' }), /timed out/);
  assert.equal(fake.received[0]?.t, 'search');
  assert.equal(fake.received[1]?.t, 'cancel');
  assert.equal(fake.received[1]?.target, fake.received[0]?.id);
});

test('aborted requests send exactly one cancellation', async () => {
  const { client, fake } = await connected({ requestTimeoutMs: 500 });
  fake.onRequest = () => null;
  const controller = new AbortController();
  const pending = client.search({ query: 'cancel' }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  assert.equal(fake.received.filter((request) => request.t === 'cancel').length, 1);
});

/**
 * Cancelling one request must not destroy the service. The daemon cancels the
 * operation cooperatively and answers with a terminal frame; the client must
 * accept that as proof and leave the process running, so other requests, caches
 * and code indexes survive.
 */
test('an acknowledged cancellation never terminates the daemon', async () => {
  const { client, fake } = await connected({ requestTimeoutMs: 20, cancelGraceMs: 1_000 });
  fake.onRequest = (req) =>
    req.t === 'cancel' ? { t: 'error', id: req.target, message: 'cancelled' } : null;

  await assert.rejects(client.search({ query: 'stall' }), /timed out/);

  assert.equal(fake.received.filter((request) => request.t === 'cancel').length, 1);
  assert.equal(fake.kills, 0, 'cooperative cancellation must not kill the service');
  assert.equal(client.ready, true);

  // The same process still serves later requests.
  fake.onRequest = null;
  assert.deepEqual(await client.search({ query: 'after cancellation' }), []);
  assert.equal(fake.kills, 0);
});

/**
 * A daemon that ignores cooperative cancellation is genuinely wedged, so
 * process ownership remains the backstop — bounded, and exactly once.
 */
test('an ignored cancellation escalates to terminating the wedged daemon', async () => {
  const { client, fake } = await connected({ requestTimeoutMs: 20, cancelGraceMs: 40 });
  fake.onRequest = () => null;

  await assert.rejects(client.search({ query: 'wedged' }), /timed out/);
  assert.equal(fake.kills, 0, 'termination must not be immediate');

  await delay(120);
  assert.equal(fake.kills, 1, 'a wedged daemon is terminated exactly once');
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

test('indexWorkspace reports progress and resolves with the indexed file count', async () => {
  const { client, fake } = await connected();
  fake.onRequest = (request) => request.t === 'index_workspace'
    ? [
        { t: 'progress', id: request.id, phase: 'running' },
        { t: 'index_ack', id: request.id, indexed: 3 },
      ]
    : defaultResponse(request);
  const progress: string[] = [];
  const count = await client.indexWorkspace('ws1', '/tmp/repo', {
    onProgress: (phase) => progress.push(phase),
  });
  assert.equal(count, 3);
  assert.deepEqual(progress, ['running']);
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
  const fake = new FakeExecm();
  const client = new ExecmClient({ dataDir: '/tmp/execm-test', binaryPath: 'execm', spawnFn: () => fake });
  await assert.rejects(client.search({ query: 'x' }), /not ready/);
});

test('execm records typed child start and exit without exposing daemon output', async () => {
  const fake = new FakeExecm();
  const starts: number[] = [];
  const exits: number[] = [];
  const client = new ExecmClient({
    dataDir: '/tmp/execm-test', binaryPath: 'execm', spawnFn: () => fake,
    diagnostics: {
      childStarted: (_name, pid) => starts.push(pid),
      childRestarted: () => undefined,
      childExited: (event) => exits.push(event.exitCode ?? -1),
    },
  });
  const started = client.start();
  fake.sendReady();
  await started;
  fake.simulateExit();

  assert.deepEqual(starts, [4343]);
  assert.deepEqual(exits, [1]);
});
