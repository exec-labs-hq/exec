import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenCodeHttpClient, OpenCodeTransportError, type FetchFn, type OpenCodeLocalMcpConfig } from '../src/harness-host/transport/opencode.js';
import { name, token } from './openCodeCanvasFixture.js';

const config: OpenCodeLocalMcpConfig = {
  type: 'local', command: ['/tmp/exec-mcp-fixture', '--canvas-only'],
  environment: { EXEC_MCP_TOKEN: token }, cwd: '/tmp/exec-canvas-fixture',
};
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

async function refuses(client: OpenCodeHttpClient) {
  await assert.rejects(client.attachMcp!(name, config), error => {
    assert.ok(error instanceof OpenCodeTransportError);
    assert.equal(error.message, 'OpenCode could not connect its Exec tools.');
    assert.ok(!error.message.includes(token));
    return true;
  });
}

test('authenticated preflight, exact attachment and fresh own-target connected proof run once in order', async () => {
  const f = fixture([json({ unrelated: { status: 'connected' } }), json({ status: { [name]: { status: 'connected' } } }), json({ [name]: { status: 'connected' } })]);
  await f.client.attachMcp!(name, config);
  assert.deepEqual(f.calls.map(call => call.init?.method), ['GET', 'POST', 'GET']);
  for (const call of f.calls) {
    assert.equal(call.url, 'http://127.0.0.1:1/mcp');
    assert.equal(new Headers(call.init?.headers).get('Authorization'), `Basic ${Buffer.from('exec:synthetic-password').toString('base64')}`);
    assert.ok(!call.url.includes(token));
  }
  assert.deepEqual(JSON.parse(String(f.calls[1].init?.body)), { name, config });
});

test('preflight refuses the exact existing name without sending attachment', async () => {
  const f = fixture([json({ [name]: { status: 'disabled' } })]);
  await refuses(f.client);
  assert.equal(f.calls.length, 1);
});

for (const target of [undefined, { status: 'disabled' }, { status: 'failed', error: token },
  { status: 'needs_auth' }, { status: 'needs_client_registration', error: token },
  { status: 'connected', unexpected: token }, 'connected', null]) {
  const label = target !== null && typeof target === 'object' ? target.status : typeof target;
  test(`fresh status refuses malformed or unavailable own target ${label}`, async () => {
    const fresh = { unrelated: { status: 'connected' }, ...(target === undefined ? {} : { [name]: target }) };
    const f = fixture([json({}), json({ status: {} }), json(fresh)]);
    await refuses(f.client);
    assert.equal(f.calls.length, 3);
  });
}

for (const response of [json([]), new Response('{'), new Response(new Uint8Array([255])),
  new Response('{}', { status: 403 }), new Response('{}', { headers: { 'content-length': String(256 * 1024 + 1) } }),
  new Response(' '.repeat(256 * 1024 + 1))]) {
  test('preflight refuses invalid, unauthorized or oversized data without exposing its body', async () => {
    const f = fixture([response]);
    await refuses(f.client);
    assert.equal(f.calls.length, 1);
  });
}

test('oversized POST response is bounded before a fresh status read', async () => {
  const f = fixture([json({}), new Response(' '.repeat(256 * 1024 + 1))]);
  await refuses(f.client);
  assert.equal(f.calls.length, 2);
});

test('one attachment deadline cancels a blocked body reader and settles safely', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let canceled = false;
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    pull: () => { entered(); }, cancel: () => { canceled = true; },
  });
  const f = fixture([new Response(stream)]);
  const refused = refuses(f.client);
  await reading;
  t.mock.timers.tick(10_000);
  await refused;
  assert.equal(canceled, true);
  assert.equal(f.calls.length, 1);
});
