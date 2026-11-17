import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterError } from '../src/harness-host/adapter.js';
import { customAcpMcp } from '../src/harness-host/mcp/customMcpShapes.js';
import { reviewAdapter } from './support/acpReviewFixtures.js';
import { fixture, request } from './opencodeV2Fixture.js';

const remote = JSON.stringify([{ name: 'Remote', type: 'http', url: 'https://vendor.example/mcp', headers: {} }]);

test('V2 startup failures after native session creation still delete private history and close', async () => {
  const f = fixture();
  await assert.rejects(f.adapter.create({ ...request, sessionMode: 'tool_free_output', modelId: 'missing/model' }),
    error => error instanceof AdapterError && error.code === 'invalid_request');
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close']);
});

test('native delete failure is visible and still physically closes the ACP child', async () => {
  const f = fixture('2.3.0', false, { deleteFailure: true });
  const ready = await f.adapter.create({ ...request, sessionMode: 'tool_free_output' });
  await assert.rejects(f.adapter.close(ready.session), error => error instanceof AdapterError
    && error.message === 'Exec could not remove this private OpenCode session.');
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close']);
  await f.adapter.close(ready.session);
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close'], 'history failure cannot reopen or re-close a physical child');
  const next = await f.adapter.create(request);
  await f.adapter.close(next.session);
});

test('startup history-removal failure reports the error without retaining a dead owner', async () => {
  const f = fixture('2.3.0', false, { deleteFailure: true });
  await assert.rejects(f.adapter.create({ ...request, sessionMode: 'tool_free_output', modelId: 'missing/model' }),
    /could not remove this private OpenCode session/);
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close']);
  const next = await f.adapter.create(request);
  await f.adapter.close(next.session);
});

test('EOF after completed output preserves the first history failure without retaining a dead owner', async () => {
  const f = fixture('2.3.0', false, { deleteFailure: true });
  const ready = await f.adapter.create({ ...request, sessionMode: 'tool_free_output' });
  f.adapter.bound(ready.session);
  await f.adapter.send(ready.session, 'Reply Connected.', { execTurnId: 'turn-v2' });
  await f.settled();
  assert.ok(f.events.some(({ event }) => event.kind === 'message_completed' && event.text === 'Connected.'));
  f.callbacks().onClosed();
  await f.settled();
  await assert.rejects(f.adapter.close(ready.session), /could not remove this private OpenCode session/);
  await f.adapter.close(ready.session);
  const next = await f.adapter.create(request);
  await f.adapter.close(next.session);
  assert.deepEqual(f.calls, ['ACP', 'delete:native-v2', 'close', 'ACP', 'close']);
});

test('concurrent private closes share one native history removal request', async () => {
  const f = fixture();
  const ready = await f.adapter.create({ ...request, sessionMode: 'tool_free_output' });
  await Promise.all([f.adapter.close(ready.session), f.adapter.close(ready.session)]);
  assert.equal(f.calls.filter(call => call.startsWith('delete:')).length, 1);
});

test('HTTP MCP is refused when the V2 agent explicitly does not advertise HTTP support', async () => {
  const f = fixture('2.3.0', false, { httpCapable: false });
  await assert.rejects(f.adapter.create({ ...request, customMcpConfig: remote }), error =>
    error instanceof AdapterError && error.code === 'unsupported_capability');
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.calls, ['ACP', 'close']);
});

test('HTTP MCP requires an explicit native capability advertisement', async () => {
  const f = fixture('2.3.0', false, { httpCapable: null });
  await assert.rejects(f.adapter.create({ ...request, customMcpConfig: remote }), error =>
    error instanceof AdapterError && error.code === 'unsupported_capability');
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.calls, ['ACP', 'close']);
});

test('other ACP packs still refuse saved HTTP servers', () => {
  assert.throws(() => customAcpMcp({ ...request, customMcpConfig: remote }, 'copilot'), error =>
    error instanceof AdapterError && error.code === 'unsupported_capability');
});

test('ACP packs without a close hook retain their ordinary close behavior', async () => {
  let closed = 0;
  const adapter = reviewAdapter({ onClose: () => { closed += 1; } });
  const ready = await adapter.create(request);
  await adapter.close(ready.session);
  await adapter.close(ready.session);
  assert.equal(closed, 1);
});
