import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterError, type CreateSessionRequest } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import {
  OpenCodeHttpClient, OpenCodeTransportError, type FetchFn, type OpenCodeConnection, type OpenCodeMcpConfig,
} from '../src/harness-host/transport/opencode.js';
import { name as canvasName } from './openCodeCanvasFixture.js';

const secret = 'private-saved-mcp-value';
const config: OpenCodeMcpConfig = { type: 'local', command: ['/usr/bin/fixture'], environment: { API_KEY: secret } };
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

function fixture(responses: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    const response = responses.shift();
    assert.ok(response, 'Unexpected extra request');
    return response;
  };
  return { calls, client: new OpenCodeHttpClient('http://127.0.0.1:1', 'synthetic-password', fetchFn) };
}

test('a saved server replaces a same-name server for this child through the authenticated API', async () => {
  const f = fixture([json({ Docs: { status: 'connected' } }), json({ Docs: { status: 'connected' } })]);
  await f.client.attachMcp!('Docs', config, 'saved');
  // No preflight refusal: an existing same-name server is replaced, and no file is involved.
  assert.deepEqual(f.calls.map(call => call.init?.method), ['POST', 'GET']);
  assert.deepEqual(JSON.parse(String(f.calls[0].init?.body)), { name: 'Docs', config });
  assert.ok(f.calls.every(call => !call.url.includes(secret)));
});

test('a saved server must connect, and a failure never echoes its credentials', async () => {
  const f = fixture([json({}), json({ Docs: { status: 'failed', error: secret } })]);
  await assert.rejects(f.client.attachMcp!('Docs', config, 'saved'), (error: unknown) =>
    error instanceof OpenCodeTransportError && !error.message.includes(secret));
});

test('saved names cannot take Exec-owned names, and Canvas descriptors still refuse an existing name', async () => {
  for (const reserved of ['exec', 'exec_tools', canvasName, 'bad name']) {
    const f = fixture([]);
    await assert.rejects(f.client.attachMcp!(reserved, config, 'saved'), OpenCodeTransportError);
    assert.equal(f.calls.length, 0, reserved);
  }
  const f = fixture([json({ [canvasName]: { status: 'disabled' } })]);
  await assert.rejects(f.client.attachMcp!(canvasName, config), OpenCodeTransportError);
  assert.deepEqual(f.calls.map(call => call.init?.method), ['GET']);
});

test('the adapter attaches each saved server over the connection, never through the environment', async () => {
  const attached: Array<[string, OpenCodeMcpConfig, string | undefined]> = [];
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true }), createSession: async () => ({ id: 'native' }),
    getSession: async id => ({ id }), deleteSession: async () => {}, listMessages: async () => [],
    listCommands: async () => [], listModels: async () => ({ providers: [], defaultModels: {} }),
    attachMcp: async (name, mcp, kind) => { attached.push([name, mcp, kind]); },
    prompt: async () => {}, command: async () => {}, abort: async () => {}, respondPermission: async () => {},
    events: async (signal) => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
    close: async () => {},
  };
  const adapter = new OpenCodeAdapter({ emit: () => undefined, connectionFactory: async () => connection });
  const request: CreateSessionRequest = { sessionId: 'chat', threadId: 'thread', bindingGeneration: 1,
    worktreePath: '/tmp/worktree', customMcpConfig: JSON.stringify([
      { name: 'Docs', type: 'stdio', command: '/usr/bin/fixture', args: [], env: { API_KEY: secret } }]) };
  const ready = await adapter.create(request);
  try {
    assert.deepEqual(attached, [['Docs',
      { type: 'local', command: ['/usr/bin/fixture'], environment: { API_KEY: secret } }, 'saved']]);
  } finally { await adapter.close(ready.session); }
  const unsupported = new OpenCodeAdapter({ emit: () => undefined,
    connectionFactory: async () => ({ ...connection, attachMcp: undefined }) });
  await assert.rejects(unsupported.create(request), (error: unknown) =>
    error instanceof AdapterError && !error.message.includes(secret));
});

test('Exec\'s own server is attached by its exact name and nothing else may use that kind', async () => {
  const f = fixture([json({ exec: { status: 'connected' } }), json({ exec: { status: 'connected' } })]);
  await f.client.attachMcp!('exec', config, 'exec');
  assert.deepEqual(f.calls.map(call => call.init?.method), ['POST', 'GET']);
  for (const other of ['Docs', 'exec_tools', canvasName]) {
    const refused = fixture([]);
    await assert.rejects(refused.client.attachMcp!(other, config, 'exec'), OpenCodeTransportError);
    assert.equal(refused.calls.length, 0, other);
  }
});
