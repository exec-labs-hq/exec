import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Duplex, PassThrough } from 'node:stream';
import { PiMcpRelay } from '../src/harness-host/packs/pi/mcp/relay.js';
import { PiMcpClient } from '../src/harness-host/packs/pi/mcp/client.js';
import { PiMcpExtensionWire } from '../src/harness-host/packs/pi/mcp/extensionWire.js';
import { PI_MCP_FRAME_BYTES, type PiMcpRequest, type PiMcpResponse } from '../src/harness-host/packs/pi/mcp/wire.js';

class Client {
  revision = 1;
  instructions = 'Use Exec tools.';
  tools = [{ name: 'artifact_read', inputSchema: { type: 'object' as const } }];
  calls: { name: string; args: Record<string, unknown>; signal?: AbortSignal }[] = [];
  run: (signal?: AbortSignal) => Promise<unknown> = async () => ({ content: [{ type: 'text', text: 'ok' }] });
  listTools() { return this.tools; }
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    this.calls.push({ name, args, ...(signal ? { signal } : {}) });
    return this.run(signal);
  }
}

function fixture(options: { scoped?: boolean; resumeSessionFile?: string } = {}) {
  const toRelay = new PassThrough();
  const fromRelay = new PassThrough();
  const host = Duplex.from({ readable: toRelay, writable: fromRelay });
  const peer = Duplex.from({ readable: fromRelay, writable: toRelay });
  peer.on('error', () => {});
  const client = new Client();
  const relay = new PiMcpRelay(host, {
    client: client as unknown as PiMcpClient, worktreePath: '/tmp/project', scoped: options.scoped ?? false,
    resumeSessionFile: options.resumeSessionFile ?? null, instructions: 'Prefer Exec browser tools.',
  });
  let buffer = '';
  const responses: PiMcpResponse[] = [];
  const pending = new Map<string, (response: PiMcpResponse) => void>();
  peer.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const response = JSON.parse(buffer.slice(0, newline)) as PiMcpResponse;
      buffer = buffer.slice(newline + 1);
      responses.push(response);
      pending.get(response.id)?.(response);
      pending.delete(response.id);
    }
  });
  function send(request: PiMcpRequest): Promise<PiMcpResponse> {
    return new Promise((resolve) => {
      pending.set(request.id, resolve);
      peer.write(JSON.stringify(request) + '\n');
    });
  }
  function raw(value: string | Buffer): void { peer.write(value); }
  async function ready(): Promise<void> {
    await send({ id: '1', type: 'catalog' });
    await send({ id: '2', type: 'ready', revision: 1, toolNames: ['artifact_read'], sessionFile: options.resumeSessionFile ?? null });
    await relay.waitReady(100);
  }
  function close(): void { relay.close(); peer.destroy(); }
  return { client, relay, send, raw, ready, responses, host, close };
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'condition timed out');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('catalog readiness requires exactly the advertised tool names and revision', async (t) => {
  const f = fixture();
  t.after(f.close);
  const response = await f.send({ id: '1', type: 'catalog' });
  assert.deepEqual(response.result, {
    revision: 1, tools: f.client.tools, worktreePath: '/tmp/project', scoped: false,
    resumeSessionFile: null, instructions: 'Use Exec tools.\n\nPrefer Exec browser tools.',
  });
  const waiting = f.relay.waitReady(100);
  await f.send({ id: '2', type: 'ready', revision: 1, toolNames: ['artifact_read'], sessionFile: null });
  await waiting;
});

test('rejects missing, additional, duplicate and stale registered tool identities', async (t) => {
  for (const ready of [
    { revision: 1, toolNames: [] },
    { revision: 1, toolNames: ['artifact_read', 'browser_open'] },
    { revision: 1, toolNames: ['artifact_read', 'artifact_read'] },
    { revision: 0, toolNames: ['artifact_read'] },
  ]) {
    const f = fixture({ scoped: true });
    t.after(f.close);
    await f.send({ id: '1', type: 'catalog' });
    const waiting = f.relay.waitReady(100);
    f.raw(JSON.stringify({ id: '2', type: 'ready', sessionFile: null, ...ready }) + '\n');
    await assert.rejects(waiting, /could not register/);
    assert.equal(f.host.destroyed, true);
  }
});

test('does not accept readiness when the live catalog revision changed', async (t) => {
  const f = fixture({ scoped: true });
  t.after(f.close);
  await f.send({ id: '1', type: 'catalog' });
  f.client.revision = 2;
  const waiting = f.relay.waitReady(100);
  f.raw(JSON.stringify({ id: '2', type: 'ready', revision: 1, toolNames: ['artifact_read'], sessionFile: null }) + '\n');
  await assert.rejects(waiting, /could not register/);
});

test('resume waits for the intended session file after the initial session_start', async (t) => {
  const f = fixture({ resumeSessionFile: '/tmp/intended.jsonl', scoped: true });
  t.after(f.close);
  await f.send({ id: '1', type: 'catalog' });
  await f.send({ id: '2', type: 'ready', revision: 1, toolNames: ['artifact_read'], sessionFile: null });
  await assert.rejects(f.relay.waitReady(10), /in time/);
  await f.send({ id: '3', type: 'ready', revision: 1, toolNames: ['artifact_read'], sessionFile: '/tmp/intended.jsonl' });
  await f.relay.waitReady(100);
});

test('scoped calls cannot execute before successful session readiness', async (t) => {
  const f = fixture({ scoped: true, resumeSessionFile: '/tmp/intended.jsonl' });
  t.after(f.close);
  const response = await f.send({ id: '1', type: 'call', name: 'artifact_read', arguments: {} });
  assert.ok(response.error);
  assert.equal(f.client.calls.length, 0);
});

test('assembles split UTF-8 requests without echoing them into the peer', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.ready();
  const frame = Buffer.from(JSON.stringify({ id: '3', type: 'call', name: 'artifact_read', arguments: { path: '日本語.html' } }) + '\n');
  const start = frame.indexOf(Buffer.from('日本語'));
  f.raw(frame.subarray(0, start + 1));
  f.raw(frame.subarray(start + 1));
  await until(() => f.responses.some((response) => response.id === '3'));
  assert.deepEqual(f.client.calls[0].args, { path: '日本語.html' });
  assert.ok(f.responses.every((response) => !('type' in response)));
});

test('duplicate call IDs never execute an action twice, even after completion', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.ready();
  const call = { id: '3', type: 'call' as const, name: 'artifact_read', arguments: { path: 'index.html' } };
  await f.send(call);
  f.raw(JSON.stringify(call) + '\n' + JSON.stringify(call) + '\n');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.client.calls.length, 1);
  assert.equal(f.responses.filter((response) => response.id === '3').length, 1);
});

test('malformed, oversized and invalid ordinal requests close the owned connection', async (t) => {
  for (const line of [
    '{invalid}\n', JSON.stringify({ id: '1', type: 'execute' }) + '\n',
    JSON.stringify({ id: '0', type: 'catalog' }) + '\n',
    JSON.stringify({ id: '33', type: 'catalog' }) + '\n',
    'x'.repeat(PI_MCP_FRAME_BYTES),
  ]) {
    const f = fixture();
    t.after(f.close);
    const waiting = f.relay.waitReady(100);
    f.raw(line);
    await assert.rejects(waiting, /invalid|too large/);
    assert.equal(f.host.destroyed, true);
    assert.equal(f.client.calls.length, 0);
  }
});

test('bounds in-flight calls and cancels the exact admitted action', async (t) => {
  const f = fixture();
  t.after(f.close);
  f.client.run = (signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('provider_secret')), { once: true });
  });
  await f.ready();
  const pending = Array.from({ length: 8 }, (_, index) => f.send({ id: String(index + 3), type: 'call', name: 'artifact_read', arguments: {} }));
  await until(() => f.client.calls.length === 8);
  const busy = await f.send({ id: '11', type: 'call', name: 'artifact_read', arguments: {} });
  assert.match(busy.error ?? '', /Too many/);
  assert.equal(f.client.calls.length, 8);
  await f.send({ id: '12', type: 'cancel', targetId: '3' });
  const cancelled = await pending[0];
  assert.match(cancelled.error ?? '', /may have completed/);
  assert.equal(f.client.calls[0].signal?.aborted, true);
  assert.equal(f.client.calls[1].signal?.aborted, false);
  f.relay.close();
  assert.ok(f.client.calls.every((call) => call.signal?.aborted));
});

test('provider exceptions never expose secret text but valid MCP results retain recovery details', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.ready();
  f.client.run = async () => { throw new Error('EXEC_MCP_TOKEN=private_capability'); };
  const error = await f.send({ id: '3', type: 'call', name: 'artifact_read', arguments: {} });
  assert.equal(error.error, 'Exec tools are unavailable.');
  assert.ok(!JSON.stringify(error).includes('private_capability'));
  const result = { isError: true, content: [{ type: 'text', text: 'busy' }], structuredContent: { code: 'busy', retryable: true } };
  f.client.run = async () => result;
  assert.deepEqual((await f.send({ id: '4', type: 'call', name: 'artifact_read', arguments: {} })).result, result);
});

test('oversized results become bounded errors without corrupting the next response', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.ready();
  f.client.run = async () => ({ content: [{ type: 'text', text: 'x'.repeat(PI_MCP_FRAME_BYTES) }] });
  const large = await f.send({ id: '3', type: 'call', name: 'artifact_read', arguments: {} });
  assert.match(large.error ?? '', /size limit/);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) < PI_MCP_FRAME_BYTES);
  f.client.run = async () => ({ content: [] });
  assert.deepEqual((await f.send({ id: '4', type: 'call', name: 'artifact_read', arguments: {} })).result, { content: [] });
});

test('end-to-end wire->relay->client preserves timeout uncertainty, error classes, and >256 KiB payloads', async (t) => {
  const toRelay = new PassThrough();
  const fromRelay = new PassThrough();
  const host = Duplex.from({ readable: toRelay, writable: fromRelay });
  const ext = Duplex.from({ readable: fromRelay, writable: toRelay });
  let hangCalls = false;
  let disconnectOnCall = false;
  const dispatched: Record<string, any>[] = [];
  const peer = {
    line: undefined as ((line: string) => void) | undefined,
    exit: undefined as ((reason: string) => void) | undefined,
    onLine(handler: (line: string) => void) { this.line = handler; },
    onExit(handler: (reason: string) => void) { this.exit = handler; },
    log() {},
    write(line: string) {
      const req = JSON.parse(line);
      if (req.id === undefined) return;
      if (req.method === 'tools/call') {
        dispatched.push(req);
        if (disconnectOnCall) { queueMicrotask(() => this.exit?.('disconnected')); return; }
        if (hangCalls) return;
      }
      const result = req.method === 'initialize'
        ? { protocolVersion: req.params.protocolVersion, serverInfo: { name: 'exec', version: '1.0.0' }, capabilities: { tools: {} } }
        : req.method === 'tools/list'
          ? { tools: [{ name: 'artifact_write', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: `bytes:${JSON.stringify(req.params.arguments).length}` }] };
      queueMicrotask(() => this.line?.(JSON.stringify({ jsonrpc: '2.0', id: req.id, result })));
    },
    async close() { this.exit?.('closed'); },
  };
  const client = new PiMcpClient({
    cwd: '/tmp/project', startupTimeoutMs: 50, callTimeoutMs: 30, channelFactory: () => peer,
  });
  await client.connect({ command: '/usr/bin/exec-mcp' });
  const relay = new PiMcpRelay(host, {
    client, worktreePath: '/tmp/project', scoped: false, resumeSessionFile: null, instructions: '',
  });
  const wire = new PiMcpExtensionWire(ext as any);
  t.after(async () => { relay.close(); ext.destroy(); await client.close(); });
  await wire.request({ type: 'catalog' });
  await wire.request({ type: 'ready', revision: 1, sessionFile: null, toolNames: ['artifact_write'] });

  const ok = (await wire.request({ type: 'call', name: 'artifact_write', arguments: { html: 'x'.repeat(320 * 1024) } })) as any;
  assert.match(ok.content[0].text, /^bytes:/);

  const beforeCount = dispatched.length;
  await assert.rejects(
    wire.request({ type: 'call', name: 'artifact_write', arguments: { html: '\n'.repeat(530 * 1024) } }),
    /too large|size limit/,
  );
  assert.equal(dispatched.length, beforeCount, 'oversized request must not execute');
  await assert.rejects(wire.request({ type: 'call', name: 'missing_tool', arguments: {} }), /no longer available/);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    wire.request({ type: 'call', name: 'artifact_write', arguments: {} }, preAborted.signal),
    /^Error: Exec tool call cancelled\.$/,
  );

  hangCalls = true;
  await assert.rejects(wire.request({ type: 'call', name: 'artifact_write', arguments: {} }), /may have completed/);

  const postAborted = new AbortController();
  setTimeout(() => postAborted.abort(), 5);
  await assert.rejects(
    wire.request({ type: 'call', name: 'artifact_write', arguments: {} }, postAborted.signal),
    /cancelled.*may have completed/i,
  );

  hangCalls = false;
  disconnectOnCall = true;
  await assert.rejects(wire.request({ type: 'call', name: 'artifact_write', arguments: {} }), /may have completed/);
  await assert.rejects(wire.request({ type: 'call', name: 'artifact_write', arguments: {} }), /Exec tools are unavailable\./);
});
