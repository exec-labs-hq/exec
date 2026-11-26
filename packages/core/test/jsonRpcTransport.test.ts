/**
 * The shared JSON-RPC transport.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4, reused by T5/T6/T8).
 *
 * Every test names the integration bug it prevents. The most important one is
 * `a_server_request_is_distinguished_from_a_notification`: getting that wrong is
 * how an agent integration hangs forever on an approval prompt.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  JsonRpcClient,
  JsonRpcError,
  JsonRpcTransportError,
  type JsonRpcChannel,
  type ServerRequest,
} from '../src/harness-host/transport/jsonRpc.js';
import './support/keepEventLoopAlive.js';

class FakeChannel implements JsonRpcChannel {
  readonly written: string[] = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  failWrites = false;

  write(line: string): void {
    if (this.failWrites) throw new Error('pipe is gone');
    this.written.push(line);
  }
  onLine(handler: (line: string) => void | Promise<void>): void {
    this.lineHandler = handler;
  }
  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }
  log(message: string): void {
    this.logs.push(message);
  }

  /** Simulate the peer writing one line. */
  async emit(value: unknown): Promise<void> {
    await this.lineHandler?.(typeof value === 'string' ? value : JSON.stringify(value));
  }
  exit(reason = 'the agent process exited (code 0)'): void {
    this.exitHandler?.(reason);
  }
  sent(index = 0): Record<string, unknown> {
    return JSON.parse(this.written[index]) as Record<string, unknown>;
  }
}

function setup(options: Partial<ConstructorParameters<typeof JsonRpcClient>[0]> = {}) {
  const channel = new FakeChannel();
  const notifications: Array<{ method: string; params: unknown }> = [];
  const serverRequests: ServerRequest[] = [];
  const closes: string[] = [];
  const client = new JsonRpcClient({
    channel,
    requestTimeoutMs: 50,
    onNotification: (method, params) => { notifications.push({ method, params }); },
    onServerRequest: (request) => serverRequests.push(request),
    onClose: (reason) => { closes.push(reason); },
    ...options,
  });
  return { channel, client, notifications, serverRequests, closes };
}

test('a request is framed as one newline-terminated JSON-RPC line', async () => {
  const { channel, client } = setup();

  const pending = client.request('thread/start', { cwd: '/tmp/wt' });
  channel.emit({ id: 1, result: { thread: { id: 't1' } } });
  await pending;

  assert.equal(channel.written.length, 1);
  assert.ok(channel.written[0].endsWith('\n'), 'every frame must end with a newline');
  assert.equal(channel.written[0].indexOf('\n'), channel.written[0].length - 1);
  assert.deepEqual(channel.sent(), {
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/start',
    params: { cwd: '/tmp/wt' },
  });
});

test('a result resolves the request that asked for it', async () => {
  const { channel, client } = setup();

  const pending = client.request('model/list');
  channel.emit({ id: 1, result: { data: [{ id: 'gpt-5.6' }] } });

  assert.deepEqual(await pending, { data: [{ id: 'gpt-5.6' }] });
});

/**
 * Codex omits the `jsonrpc` field on replies. A decoder that requires it would
 * drop every response from a real Codex.
 */
test('a reply without a jsonrpc field is still a reply', async () => {
  const { channel, client } = setup();

  const pending = client.request('initialize');
  channel.emit('{"id":1,"result":{"userAgent":"codex/0.145.0"}}');

  assert.deepEqual(await pending, { userAgent: 'codex/0.145.0' });
});

test('concurrent requests each settle with their own reply', async () => {
  const { channel, client } = setup();

  const first = client.request('a');
  const second = client.request('b');
  const third = client.request('c');
  channel.emit({ id: 2, result: { which: 'b' } });
  channel.emit({ id: 3, result: { which: 'c' } });
  channel.emit({ id: 1, result: { which: 'a' } });

  assert.deepEqual(await first, { which: 'a' });
  assert.deepEqual(await second, { which: 'b' });
  assert.deepEqual(await third, { which: 'c' });
  assert.equal(client.pendingCount, 0);
});

test('a peer error rejects with the vendor message, not a generic one', async () => {
  const { channel, client } = setup();

  const pending = client.request('thread/resume');
  channel.emit({ id: 1, error: { code: -32_602, message: 'no such thread' } });

  const error = await pending.then(
    () => assert.fail('must reject'),
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof JsonRpcError);
  assert.equal((error as JsonRpcError).code, -32_602);
  assert.equal((error as Error).message, 'no such thread');
});

/**
 * A vendor error and a lost connection need different UI. Collapsing them into
 * one error type would make "sign in again" and "restart Exec" indistinguishable.
 */
test('a transport failure is a different error type from a peer error', async () => {
  const { client } = setup();

  const error = await client.request('turn/start').then(
    () => assert.fail('must time out'),
    (reason: unknown) => reason,
  );

  assert.ok(error instanceof JsonRpcTransportError);
  assert.equal((error as JsonRpcTransportError).kind, 'timeout');
});

/**
 * The bug this prevents: a late answer settling whichever request reused the id.
 */
test('a timed-out request drops its slot so a late reply is discarded', async () => {
  const { channel, client } = setup();

  await client.request('slow').catch(() => {});
  assert.equal(client.pendingCount, 0);
  channel.emit({ id: 1, result: { late: true } });

  assert.ok(
    channel.logs.some((line) => line.includes('unknown request')),
    `expected a dropped-reply log, got ${JSON.stringify(channel.logs)}`,
  );
});

test('a reply for an id that was never sent is dropped', () => {
  const { channel } = setup();

  channel.emit({ id: 99, result: {} });

  assert.ok(channel.logs.some((l) => l.includes('unknown request')) && channel.logs.every((l) => !l.includes('99')));
});

/**
 * The single most common way to hang an agent integration: treating a request
 * (which has an `id` and blocks the peer) as a notification (which does not).
 */
test('a server request is distinguished from a notification by its id', () => {
  const { channel, notifications, serverRequests } = setup();

  channel.emit({ method: 'turn/started', params: { threadId: 't1' } });
  channel.emit({
    id: 7,
    method: 'item/commandExecution/requestApproval',
    params: { command: 'ls' },
  });

  assert.deepEqual(notifications, [{ method: 'turn/started', params: { threadId: 't1' } }]);
  assert.equal(serverRequests.length, 1);
  assert.equal(serverRequests[0].id, 7);
  assert.equal(serverRequests[0].method, 'item/commandExecution/requestApproval');
});

test('a server request can be answered with a result or an error', () => {
  const { channel, client } = setup();

  client.respond(7, { decision: 'accept' });
  client.respondError(8, -32_601, 'not supported');

  assert.deepEqual(channel.sent(0), { jsonrpc: '2.0', id: 7, result: { decision: 'accept' } });
  assert.deepEqual(channel.sent(1), {
    jsonrpc: '2.0',
    id: 8,
    error: { code: -32_601, message: 'not supported' },
  });
});

/**
 * Silence on a server request leaves the agent blocked forever, which the user
 * sees as a task that never finishes. An unhandled request must still be answered.
 */
test('a server request with no handler is declined rather than ignored', () => {
  const channel = new FakeChannel();
  new JsonRpcClient({ channel });

  channel.emit({ id: 7, method: 'item/tool/requestUserInput', params: {} });

  assert.deepEqual(channel.sent(0), {
    jsonrpc: '2.0',
    id: 7,
    error: { code: -32_601, message: 'item/tool/requestUserInput is not supported by this client' },
  });
});

test('a server request handler that throws still produces an error reply', () => {
  const channel = new FakeChannel();
  new JsonRpcClient({
    channel,
    onServerRequest: () => {
      throw new Error('/Users/secret/path leaked');
    },
  });

  channel.emit({ id: 7, method: 'item/fileChange/requestApproval', params: {} });

  const reply = channel.sent(0) as { error: { message: string } };
  assert.equal(reply.error.message, 'the client could not handle that request');
  assert.doesNotMatch(reply.error.message, /secret/, 'internal detail must not reach the peer');
});

/** One stray line from a vendor must not take down a live session. */
test('a malformed or non-object line is logged and skipped', async () => {
  const { channel, client } = setup();

  channel.emit('not json at all');
  channel.emit('[1,2,3]');
  channel.emit('{"neither":"id nor method"}');
  channel.emit('   ');
  const pending = client.request('still/works');
  channel.emit({ id: 1, result: { ok: true } });

  assert.deepEqual(await pending, { ok: true });
  assert.equal(channel.logs.length, 3, 'a blank line is not a fault');
});

test('a notification handler failure propagates so the native session can be stopped', async () => {
  const channel = new FakeChannel();
  let seen = 0;
  new JsonRpcClient({
    channel,
    onNotification: () => {
      seen += 1;
      if (seen === 1) throw new Error('handler bug');
    },
  });

  await assert.rejects(
    channel.emit({ method: 'first', params: {} }),
    /handler bug/,
    'a failed durable handler must reach the process channel',
  );
  assert.equal(seen, 1);
});

test('a notification with no params is delivered as an empty object', () => {
  const { channel, notifications } = setup();

  channel.emit({ method: 'thread/closed' });

  assert.deepEqual(notifications, [{ method: 'thread/closed', params: {} }]);
});

/**
 * When the agent dies, every caller must learn immediately rather than waiting
 * out its own timeout for an answer that can never arrive.
 */
test('process exit rejects every pending request at once', async () => {
  const { channel, client, closes } = setup();
  const first = client.request('a');
  const second = client.request('b');

  channel.exit('the agent process stopped (SIGKILL)');

  for (const pending of [first, second]) {
    const error = await pending.then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason,
    );
    assert.ok(error instanceof JsonRpcTransportError);
    assert.equal((error as JsonRpcTransportError).kind, 'closed');
    assert.equal((error as Error).message, 'the agent process stopped (SIGKILL)');
  }
  assert.deepEqual(closes, ['the agent process stopped (SIGKILL)']);
  assert.equal(client.isClosed, true);
});

test('a request after close is refused instead of queued forever', async () => {
  const { client } = setup();
  client.close('the agent session was closed');

  const error = await client.request('anything').then(
    () => assert.fail('must reject'),
    (reason: unknown) => reason,
  );

  assert.ok(error instanceof JsonRpcTransportError);
  assert.equal((error as JsonRpcTransportError).kind, 'closed');
});

test('close is idempotent and only reports the exit once', () => {
  const { channel, closes } = setup();

  channel.exit('first');
  channel.exit('second');

  assert.deepEqual(closes, ['first'], 'a second exit must not re-report');
});

test('notifications and replies stop being written after close', () => {
  const { channel, client } = setup();
  client.close();

  client.notify('initialized');
  client.respond(1, { decision: 'accept' });

  assert.deepEqual(channel.written, [], 'nothing may be written to a dead pipe');
});

test('a write failure rejects the request rather than leaving it pending', async () => {
  const { channel, client } = setup();
  channel.failWrites = true;

  const error = await client.request('thread/start').then(
    () => assert.fail('must reject'),
    (reason: unknown) => reason,
  );

  assert.ok(error instanceof JsonRpcTransportError);
  assert.equal(client.pendingCount, 0, 'a failed write must not leak a pending slot');
});

test('a notification is sent without an id so the peer never replies', () => {
  const { channel, client } = setup();

  client.notify('initialized');
  client.notify('with/params', { a: 1 });

  assert.deepEqual(channel.sent(0), { jsonrpc: '2.0', method: 'initialized' });
  assert.deepEqual(channel.sent(1), { jsonrpc: '2.0', method: 'with/params', params: { a: 1 } });
  assert.ok(!('id' in channel.sent(0)), 'a notification must carry no id');
});
