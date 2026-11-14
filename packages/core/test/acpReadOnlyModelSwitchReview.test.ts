import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import { AdapterError } from '../src/harness-host/adapter.js';
import { applyAcpSessionPreferences, extractAcpCatalog } from '../src/harness-host/packs/acp/acpConfigCatalog.js';

const modelOption = (currentValue: string): acp.SessionConfigOption => ({
  type: 'select', id: 'model', name: 'Model', currentValue,
  options: [{ value: 'initial', name: 'Initial' }, { value: 'requested', name: 'Requested' }],
});
const modeOption = (currentValue: string): acp.SessionConfigOption => ({
  type: 'select', id: 'mode', name: 'Mode', currentValue,
  options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }],
});
const request = { modelId: 'requested', filePolicy: 'read_only' as const };

function setup(options: { initialConfigMode?: string; legacyMode?: string; returnedConfigMode?: string }) {
  const calls: Array<{ configId: string; value: string }> = [];
  const modes: string[] = [];
  const catalog = extractAcpCatalog({
    configOptions: [modelOption('initial'), ...(options.initialConfigMode ? [modeOption(options.initialConfigMode)] : [])],
    sessionModes: options.legacyMode ? {
      currentModeId: options.legacyMode, availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }],
    } : null,
    initModels: [],
  });
  const apply = () => applyAcpSessionPreferences({
    sessionId: 'native', displayName: 'Review Agent', request, catalog,
    client: {
      setConfigOption: async ({ configId, value }) => {
        calls.push({ configId, value: String(value) });
        return { configOptions: [modelOption('requested'),
          ...(configId === 'mode' ? [modeOption(String(value))]
            : options.returnedConfigMode ? [modeOption(options.returnedConfigMode)] : []),
        ] };
      },
      setSessionMode: async (_sessionId, modeId) => { modes.push(modeId); return {}; },
    },
  });
  return { apply, calls, modes };
}

test('REV-002 model-switch response changing active plan to agent requires corrective plan configuration', async () => {
  const fixture = setup({ initialConfigMode: 'plan', returnedConfigMode: 'agent' });
  const applied = await fixture.apply();
  assert.deepEqual(fixture.calls, [{ configId: 'model', value: 'requested' }, { configId: 'mode', value: 'plan' }]);
  assert.equal(applied.restrictiveMode, 'applied');
});

test('REV-002 model-switch response removing config-based restrictive mode fails closed', async () => {
  const fixture = setup({ initialConfigMode: 'plan' });
  await assert.rejects(fixture.apply(), (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
  assert.deepEqual(fixture.calls, [{ configId: 'model', value: 'requested' }]);
});

test('REV-002 unchanged active config plan remains active after model switch', async () => {
  const fixture = setup({ initialConfigMode: 'plan', returnedConfigMode: 'plan' });
  const applied = await fixture.apply();
  assert.equal(applied.restrictiveMode, 'already_active');
  assert.deepEqual(fixture.calls, [{ configId: 'model', value: 'requested' }]);
});

test('REV-002 model config response without mode preserves separate active legacy session mode', async () => {
  const fixture = setup({ legacyMode: 'plan' });
  const applied = await fixture.apply();
  assert.equal(applied.restrictiveMode, 'already_active');
  assert.deepEqual(fixture.calls, [{ configId: 'model', value: 'requested' }]);
  assert.deepEqual(fixture.modes, []);
});

test('REV-002 model config response without mode preserves advertised legacy restrictive mode target', async () => {
  const fixture = setup({ legacyMode: 'agent' });
  const applied = await fixture.apply();
  assert.equal(applied.restrictiveMode, 'applied');
  assert.deepEqual(fixture.modes, ['plan']);
});

test('REV-002 explicit returned config mode supersedes previously active legacy mode', async () => {
  const fixture = setup({ legacyMode: 'plan', returnedConfigMode: 'agent' });
  const applied = await fixture.apply();
  assert.equal(applied.restrictiveMode, 'applied');
  assert.deepEqual(fixture.calls, [{ configId: 'model', value: 'requested' }, { configId: 'mode', value: 'plan' }]);
});

for (const returnedMode of ['agent', 'removed']) {
  test(`REV-002 plan application fails closed when authoritative response reports ${returnedMode}`, async () => {
    const catalog = extractAcpCatalog({ configOptions: [modeOption('agent')], initModels: [] });
    await assert.rejects(applyAcpSessionPreferences({
      sessionId: 'native', displayName: 'Review Agent', request: { filePolicy: 'read_only' }, catalog,
      client: { setConfigOption: async () => ({
        configOptions: returnedMode === 'removed' ? [] : [modeOption('agent')],
      }) },
    }), (error) => error instanceof AdapterError && error.code === 'unsupported_capability');
  });
}

test('REV-002 successful legacy injected plan acknowledgement without a config snapshot remains accepted', async () => {
  const catalog = extractAcpCatalog({ configOptions: [modeOption('agent')], initModels: [] });
  const applied = await applyAcpSessionPreferences({
    sessionId: 'native', displayName: 'Review Agent', request: { filePolicy: 'read_only' }, catalog,
    client: { setConfigOption: async () => undefined as unknown as acp.SetSessionConfigOptionResponse },
  });
  assert.equal(applied.restrictiveMode, 'applied');
});

for (const outcome of ['plan', 'removed', 'error', 'effort_error']) {
  test(`REV-002 effort response restores plan before live prompt, fails closed on ${outcome}`, async () => {
    const { reviewAdapter, reviewRequest } = await import('./support/acpReviewFixtures.js');
    const calls: string[] = [];
    const thinking: acp.SessionConfigOption = { type: 'select', id: 'thinking', name: 'Thinking', currentValue: 'low',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    };
    const adapter = reviewAdapter({
      response: { sessionId: 'native', configOptions: [modeOption('plan'), thinking] },
      client: {
        setConfigOption: async ({ configId }) => {
          calls.push(configId);
          if ((configId === 'mode' && outcome === 'error') || (configId === 'thinking' && outcome === 'effort_error')) throw new Error('Configuration outcome is unknown');
          return { configOptions: configId === 'mode' && outcome === 'removed' ? []
            : [modeOption(configId === 'mode' ? 'plan' : 'agent'), thinking] };
        },
        prompt: async () => { calls.push('prompt'); return { stopReason: 'end_turn' }; },
      },
    });
    const ready = await adapter.create({ ...reviewRequest, filePolicy: 'read_only' });
    adapter.bound(ready.session);
    try {
      const send = () => adapter.send(ready.session, 'Inspect', { execTurnId: 'readonly-effort', effort: 'high' });
      if (outcome === 'plan') {
        await send();
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(calls, ['thinking', 'mode', 'prompt']);
      } else {
        await assert.rejects(send(), (error) => error instanceof AdapterError);
        await assert.rejects(adapter.send(ready.session, 'Retry without effort', { execTurnId: 'retry' }),
          (error) => error instanceof AdapterError && error.code === 'unknown_session');
        assert.equal(calls.includes('prompt'), false, 'failed restrictive-mode restoration cannot permit either prompt');
      }
    } finally { await adapter.close(ready.session); }
  });
}
