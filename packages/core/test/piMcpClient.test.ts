import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { PiMcpClient } from '../src/harness-host/packs/pi/mcp/client.js';
import type { PiMcpChannel } from '../src/harness-host/packs/pi/mcp/clientTransport.js';
import type { ChildProcessChannelOptions } from '../src/harness-host/transport/childProcessChannel.js';

const basicTool: Tool = { name: 'artifact_read', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } };
class Peer implements PiMcpChannel {
  tools: Tool[] = [basicTool];
  requests: Record<string, any>[] = [];
  result: unknown = { content: [{ type: 'text', text: 'ok' }] };
  options?: ChildProcessChannelOptions;
  hangCalls = false;
  hangInitialize = false;
  hangCatalog = false;
  catalogChanges = 0;
  failClose = false;
  closeAttempts = 0;
  private line?: (line: string) => void | Promise<void>;
  private exit?: (reason: string) => void;
  onLine(handler: (line: string) => void | Promise<void>): void { this.line = handler; }
  onExit(handler: (reason: string) => void): void { this.exit = handler; }
  log(): void {}
  write(line: string): void {
    const request = JSON.parse(line) as Record<string, any>;
    this.requests.push(request);
    if (!Object.hasOwn(request, 'id')) return;
    if (request.method === 'initialize' && this.hangInitialize) return;
    if (request.method === 'tools/list' && this.hangCatalog) return;
    if (request.method === 'tools/call' && this.hangCalls) return;
    const result = request.method === 'initialize' ? {
      protocolVersion: request.params.protocolVersion,
      serverInfo: { name: 'exec', version: '1.0.0' }, capabilities: { tools: { listChanged: true } },
      instructions: 'Use Exec tools.',
    } : request.method === 'tools/list' ? { tools: this.tools } : this.result;
    queueMicrotask(() => {
      if (request.method === 'tools/list' && this.catalogChanges > 0) {
        this.catalogChanges -= 1;
        this.notifyCatalog();
      }
      void this.line?.(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    });
  }
  notifyCatalog(): void { void this.line?.(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })); }
  invalidResponse(): void { void this.line?.('{invalid'); }
  async close(): Promise<void> {
    this.closeAttempts += 1;
    if (this.failClose) throw new Error('still alive');
    this.exit?.('exited');
  }
}

function fixture(peer = new Peer(), timeout = 500) {
  const client = new PiMcpClient({
    cwd: '/tmp', startupTimeoutMs: timeout, callTimeoutMs: timeout,
    channelFactory: (options) => { peer.options = options; return peer; },
  });
  return { peer, client };
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'condition timed out');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('owns one allowlisted server process and preserves raw tool schemas', async () => {
  const { peer, client } = fixture();
  peer.tools = [{ name: 'artifact_read', inputSchema: {
    type: 'object', $defs: { path: { type: 'string' } },
    properties: { path: { $ref: '#/$defs/path' }, mode: { anyOf: [{ const: 'raw' }, { type: 'null' }] } },
    additionalProperties: false,
  } }];
  await client.connect({ command: '/usr/bin/exec-mcp', socket: '/tmp/mcp.sock', token: 'secret_capability', harnessId: 'pi' });
  assert.deepEqual(client.listTools(), peer.tools);
  assert.equal(client.instructions, 'Use Exec tools.');
  assert.equal(peer.options?.exitRequired, true);
  assert.deepEqual(peer.options?.args, []);
  assert.deepEqual(peer.options?.env, {
    EXEC_MCP_SOCKET: '/tmp/mcp.sock', EXEC_MCP_TOKEN: 'secret_capability', EXEC_HARNESS_ID: 'pi',
  });
  assert.ok(peer.requests.every((request) => !JSON.stringify(request).includes('secret_capability')));
  await client.close();
  assert.equal(peer.closeAttempts, 1);
});

test('keeps image content, structured output and tool error semantics', async () => {
  const { peer, client } = fixture();
  peer.result = {
    isError: true, content: [{ type: 'text', text: 'busy' }, { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
    structuredContent: { code: 'busy', retryable: true },
  };
  await client.connect({ command: '/usr/bin/exec-mcp' });
  assert.deepEqual(await client.callTool('artifact_read', { path: 'index.html' }), peer.result);
  await client.close();
});

test('withdrawn tools cannot execute after a live catalog change', async () => {
  const { peer, client } = fixture();
  await client.connect({ command: '/usr/bin/exec-mcp' });
  const revision = client.revision;
  peer.tools = [];
  peer.notifyCatalog();
  await until(() => client.revision > revision);
  await assert.rejects(client.callTool('artifact_read', {}), /no longer available/);
  assert.equal(peer.requests.filter((request) => request.method === 'tools/call').length, 0);
  await client.close();
});

test('Canvas forwards exact restriction and fails closed on offline catalogs', async () => {
  const { peer, client } = fixture();
  peer.tools = [];
  await assert.rejects(client.connect({ command: '/usr/bin/exec-mcp', canvasOnly: true, token: 'capability' }), /Canvas tools are unavailable/);
  assert.deepEqual(peer.options?.args, ['--canvas-only']);
  assert.equal(peer.closeAttempts, 1);
  assert.deepEqual(client.listTools(), []);
});

test('Canvas refuses ordinary catalogs and invalid capabilities before spawning', async () => {
  const { peer, client } = fixture();
  await assert.rejects(client.connect({ command: '/usr/bin/exec-mcp', canvasOnly: true }), /access is invalid/);
  assert.equal(peer.options, undefined);
  await assert.rejects(client.connect({ command: '/usr/bin/exec-mcp', canvasOnly: true, token: 'capability' }), /catalog is invalid/);
  assert.equal(peer.closeAttempts, 1);
});

test('Canvas-only catalogs admit video_* tools and still refuse every other prefix', async () => {
  const schema = { type: 'object' as const, properties: {} };
  const ok = fixture();
  ok.peer.tools = [{ name: 'canvas_list', inputSchema: schema }, { name: 'video_open', inputSchema: schema }];
  await ok.client.connect({ command: '/usr/bin/exec-mcp', canvasOnly: true, token: 'capability' });
  assert.deepEqual(ok.client.listTools().map((tool) => tool.name), ['canvas_list', 'video_open']);
  await ok.client.close();
  const bad = fixture();
  bad.peer.tools = [{ name: 'canvas_list', inputSchema: schema }, { name: 'videos_open', inputSchema: schema }];
  await assert.rejects(bad.client.connect({ command: '/usr/bin/exec-mcp', canvasOnly: true, token: 'capability' }), /catalog is invalid/);
});

test('cancels an in-flight action without replaying it', async () => {
  const { peer, client } = fixture();
  peer.hangCalls = true;
  await client.connect({ command: '/usr/bin/exec-mcp' });
  const controller = new AbortController();
  const result = client.callTool('artifact_read', {}, controller.signal);
  await until(() => peer.requests.some((request) => request.method === 'tools/call'));
  controller.abort();
  await assert.rejects(result);
  await until(() => peer.requests.some((request) => request.method === 'notifications/cancelled'));
  assert.equal(peer.requests.filter((request) => request.method === 'tools/call').length, 1);
  await client.close();
});

test('bounds call concurrency and arguments before dispatch', async () => {
  const { peer, client } = fixture();
  peer.hangCalls = true;
  await client.connect({ command: '/usr/bin/exec-mcp' });
  await assert.rejects(client.callTool('artifact_read', { text: 'x'.repeat(1_048_576) }), /too large|size limit/);
  const calls = Array.from({ length: 8 }, () => client.callTool('artifact_read', {}).catch(() => undefined));
  await assert.rejects(client.callTool('artifact_read', {}), /Too many/);
  await client.close();
  await Promise.all(calls);
  assert.equal(peer.requests.filter((request) => request.method === 'tools/call').length, 8);
});

test('failed physical cleanup retains the exact child for a later retry', async () => {
  const { peer, client } = fixture();
  await client.connect({ command: '/usr/bin/exec-mcp' });
  peer.failClose = true;
  await assert.rejects(client.close(), /still alive/);
  assert.deepEqual(client.listTools(), []);
  peer.failClose = false;
  await client.close();
  assert.equal(peer.closeAttempts, 2);
});

test('rejects duplicate tool identities and bounded catalogs during startup', async () => {
  for (const tools of [[basicTool, basicTool], Array.from({ length: 257 }, (_, index) => ({ ...basicTool, name: `tool_${index}` }))]) {
    const { peer, client } = fixture();
    peer.tools = tools;
    await assert.rejects(client.connect({ command: '/usr/bin/exec-mcp' }), /catalog is/);
    assert.deepEqual(client.listTools(), []);
    assert.equal(peer.closeAttempts, 1);
  }
});

test('bounds initialization and first catalog discovery with one startup deadline', async () => {
  for (const phase of ['initialize', 'catalog']) {
    const { peer, client } = fixture(new Peer(), 20);
    peer.hangInitialize = phase === 'initialize';
    peer.hangCatalog = phase === 'catalog';
    const started = Date.now();
    await assert.rejects(client.connect({ command: '/usr/bin/exec-mcp' }));
    assert.ok(Date.now() - started < 1_000);
    assert.deepEqual(client.listTools(), []);
    assert.equal(peer.closeAttempts, 1);
  }
});

test('malformed wire closes pending calls and removes the catalog', async () => {
  const { peer, client } = fixture();
  peer.hangCalls = true;
  await client.connect({ command: '/usr/bin/exec-mcp' });
  const result = client.callTool('artifact_read', {});
  peer.invalidResponse();
  await assert.rejects(result);
  assert.deepEqual(client.listTools(), []);
  await client.close();
  assert.equal(peer.closeAttempts, 1);
});

test('catalog notification storms yield after two refreshes so calls can proceed', async (t) => {
  const { peer, client } = fixture();
  t.after(() => client.close());
  await client.connect({ command: '/usr/bin/exec-mcp' });
  const initial = peer.requests.filter((request) => request.method === 'tools/list').length;
  peer.catalogChanges = 5;
  peer.notifyCatalog();
  await until(() => peer.requests.filter((request) => request.method === 'tools/list').length >= initial + 2);
  await client.callTool('artifact_read', {});
  assert.equal(peer.requests.filter((request) => request.method === 'tools/list').length, initial + 2);
});

test('pending metadata does not delay an action against the last validated catalog', async (t) => {
  const { peer, client } = fixture();
  t.after(() => client.close());
  await client.connect({ command: '/usr/bin/exec-mcp' });
  peer.hangCatalog = true;
  peer.notifyCatalog();
  await until(() => peer.requests.filter((request) => request.method === 'tools/list').length === 2);
  const result = client.callTool('artifact_read', { path: 'index.html' });
  void result.catch(() => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(peer.requests.filter((request) => request.method === 'tools/call').length, 1);
  assert.deepEqual(await result, { content: [{ type: 'text', text: 'ok' }] });
});
