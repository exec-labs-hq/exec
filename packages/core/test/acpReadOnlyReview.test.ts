import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import { AdapterError } from '../src/harness-host/adapter.js';
import { applyAcpSessionPreferences, extractAcpCatalog } from '../src/harness-host/packs/acp/acpConfigCatalog.js';
import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { reviewAdapter, reviewRequest } from './support/acpReviewFixtures.js';

function catalog(mode?: 'plan' | 'agent') {
  return extractAcpCatalog({ configOptions: mode ? [{
    type: 'select', id: 'mode', name: 'Mode', currentValue: mode,
    options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }],
  }] : [], initModels: [] });
}
const args = { sessionId: 'native', displayName: 'Review Agent', request: { filePolicy: 'read_only' as const } };

test('REV-002 rejects read-only startup with no restrictive mode and cleans the opened connection', async () => {
  let closes = 0;
  const adapter = reviewAdapter({ onClose: () => { closes += 1; } });
  await assert.rejects(adapter.create({ ...reviewRequest, filePolicy: 'read_only' }),
    (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
  assert.equal(closes, 1);
});

test('REV-002 distinguishes active, successfully applied, and unavailable restrictive modes', async () => {
  const active = await applyAcpSessionPreferences({ ...args, client: {}, catalog: catalog('plan') });
  assert.equal(Reflect.get(active, 'restrictiveMode'), 'already_active');
  let applies = 0;
  const applied = await applyAcpSessionPreferences({ ...args, client: {
    setConfigOption: async () => { applies += 1; return { configOptions: [{ type: 'select', id: 'mode', name: 'Mode', currentValue: 'plan', options: [{ value: 'plan', name: 'Plan' }] }] }; },
  }, catalog: catalog('agent') });
  assert.equal(applies, 1);
  assert.equal(Reflect.get(applied, 'restrictiveMode'), 'applied');
  const unavailable = await applyAcpSessionPreferences({ ...args, request: {}, client: {}, catalog: catalog() });
  assert.equal(Reflect.get(unavailable, 'restrictiveMode'), 'unavailable');
  await assert.rejects(applyAcpSessionPreferences({ ...args, client: {}, catalog: catalog('agent') }),
    (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
});

test('REV-002 read-only permission callbacks reject mutation and unknown kinds before exposing an allow option', async () => {
  let callbacks!: AcpConnectionCallbacks;
  const adapter = reviewAdapter({
    response: { sessionId: 'native', modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }] } },
    onCallbacks: (value) => { callbacks = value; },
  });
  const ready = await adapter.create({ ...reviewRequest, filePolicy: 'read_only' });
  adapter.bound(ready.session);
  try {
    for (const kind of ['edit', 'write', 'delete', 'execute', 'other', undefined]) {
      const response = await Promise.race([
        callbacks.onPermissionRequest({ sessionId: 'native',
          toolCall: { toolCallId: String(kind), title: 'Modify', ...(kind ? { kind } : {}) },
          options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'Deny', kind: 'reject_once' },
          ],
        } as acp.RequestPermissionRequest),
        new Promise((resolve) => setTimeout(() => resolve('permission was forwarded'), 20)),
      ]);
      assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'no' } }, String(kind));
    }
  } finally { await adapter.close(ready.session); }
});

test('REV-002 only verified zero-tool launch enforcement permits read-only startup without plan', async () => {
  const { OMP_ACP_DIALECT } = await import('../src/harness-host/packs/omp/dialect.js');
  const ordinary = reviewAdapter({ dialect: OMP_ACP_DIALECT });
  await assert.rejects(ordinary.create({ ...reviewRequest, filePolicy: 'read_only' }),
    (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
  const toolFree = reviewAdapter({ dialect: OMP_ACP_DIALECT });
  const ready = await toolFree.create({ ...reviewRequest, filePolicy: 'read_only', sessionMode: 'tool_free_output' });
  await toolFree.close(ready.session);
  const unverified = reviewAdapter({ dialect: { toolFreeLaunchArgs: ['--no-tools'] } });
  await assert.rejects(unverified.create({ ...reviewRequest, filePolicy: 'read_only', sessionMode: 'tool_free_output' }),
    (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
});
