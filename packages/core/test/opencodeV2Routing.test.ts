import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterError } from '../src/harness-host/adapter.js';
import { fixture, request } from './opencodeV2Fixture.js';

test('OpenCode 2.3 creates an ACP session with models, effort and a completed transcript', async () => {
  const f = fixture();
  const ready = await f.adapter.create({ ...request, modelId: 'openai/gpt-test' });
  try {
    f.adapter.bound(ready.session);
    assert.deepEqual(f.calls, ['ACP']);
    assert.equal(ready.session.nativeSessionId, 'native-v2');
    assert.equal(ready.capabilities.nativeReconciliation, 'none');
    assert.deepEqual(ready.models.map(model => model.id), ['opencode/free-model', 'openai/gpt-test']);
    assert.ok(f.preferences.some(change => change.configId === 'model' && change.value === 'openai/gpt-test'));
    await f.adapter.send(ready.session, 'Reply with Connected.', { execTurnId: 'turn-v2', effort: 'high' });
    await f.settled();
    assert.equal(f.prompts[0]?.prompt[0]?.type, 'text');
    assert.ok(f.preferences.some(change => change.configId === 'effort' && change.value === 'high'));
    assert.ok(f.events.some(({ event }) => event.kind === 'message_completed' && event.text === 'Connected.'));
    assert.ok(f.events.some(({ event }) => event.kind === 'turn' && event.status === 'completed'));
  } finally { await f.adapter.close(ready.session); }
});

for (const version of ['3.0.0', '0.9.0', '2.0.0', 'unrecognized']) {
  test(`OpenCode ${version} is incompatible and cannot launch`, async () => {
    const f = fixture(version);
    const inventory = await f.adapter.detect({});
    assert.equal(inventory.readiness, 'incompatible');
    await assert.rejects(f.adapter.create(request), error => error instanceof AdapterError && error.code === 'incompatible_version');
    assert.deepEqual(f.calls, []);
  });
}

test('OpenCode V2 resumes the native session and keeps its ACP owner for cancellation and close', async () => {
  const f = fixture();
  const ready = await f.adapter.resume({ ...request, nativeSessionId: 'saved-v2' });
  f.adapter.bound(ready.session);
  await f.adapter.interrupt(ready.session);
  await f.adapter.close(ready.session);
  await f.adapter.close(ready.session);
  assert.deepEqual(f.calls, ['ACP', 'resume:saved-v2', 'cancel:saved-v2', 'close']);
});

test('OpenCode V2 refuses read-only admission before connecting', async () => {
  const f = fixture();
  await assert.rejects(f.adapter.create({ ...request, filePolicy: 'read_only' }),
    error => error instanceof AdapterError && error.code === 'unsupported_capability');
  assert.deepEqual(f.calls, []);
});

test('OpenCode V2 passes standard stdio and HTTP MCP descriptors to session/new', async () => {
  const f = fixture();
  const ready = await f.adapter.create({ ...request, customMcpConfig: JSON.stringify([
    { name: 'Knowledge', type: 'stdio', command: '/usr/bin/fixture', args: [], env: { API_KEY: 'private-fixture' } },
    { name: 'Remote', type: 'http', url: 'https://vendor.example/mcp', headers: { Authorization: 'private-header' } },
  ]) });
  try {
    assert.deepEqual(f.opened[0]?.mcpServers, [
      { name: 'Knowledge', command: '/usr/bin/fixture', args: [], env: [{ name: 'API_KEY', value: 'private-fixture' }] },
      { type: 'http', name: 'Remote', url: 'https://vendor.example/mcp', headers: [{ name: 'Authorization', value: 'private-header' }] },
    ]);
    assert.ok(!JSON.stringify(ready).includes('private-fixture'));
  } finally { await f.adapter.close(ready.session); }
});

test('tool-free V2 sessions never switch to plan or attach tools and deny unexpected approvals', async () => {
  const f = fixture();
  const ready = await f.adapter.create({ ...request, sessionMode: 'tool_free_output' });
  try {
    f.adapter.bound(ready.session);
    assert.deepEqual(f.opened[0]?.mcpServers, []);
    assert.ok(!f.preferences.some(change => change.configId === 'mode'));
    const response = await f.callbacks().onPermissionRequest({ sessionId: 'native-v2',
      toolCall: { toolCallId: 'tool-1', kind: 'execute', title: 'Run a command' },
      options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' }] });
    assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'reject' } });
    assert.ok(!f.events.some(({ event }) => event.kind === 'approval_request'));
  } finally { await f.adapter.close(ready.session); }
});

test('OpenCode V2 projects assistant chunks through the common durable transcript mapper', async () => {
  const f = fixture('2.3.0', true);
  const ready = await f.adapter.create({ ...request, transcriptProtocol: 'v2' });
  try {
    f.adapter.bound(ready.session);
    await f.adapter.send(ready.session, 'Reply Connected.', { execTurnId: 'turn-v2' });
    await f.settled();
    assert.ok(f.events.some(({ event }) => event.kind === 'item_upsert'));
    assert.ok(f.events.some(({ event }) => event.kind === 'turn' && event.status === 'completed'));
  } finally { await f.adapter.close(ready.session); }
});

test('closing a private V2 request deletes its native history before stopping its child', async () => {
  const f = fixture();
  const ready = await f.adapter.create({ ...request, sessionMode: 'tool_free_output' });
  await f.adapter.close(ready.session);
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close']);
});
