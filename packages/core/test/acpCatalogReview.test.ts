import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import { extractAcpCatalog } from '../src/harness-host/packs/acp/acpConfigCatalog.js';
import { MAX_MODELS_JSON_BYTES } from '../src/harness-host/packs/acp/acpEffortCatalog.js';
import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { KIMI_CODE_ACP_DIALECT } from '../src/harness-host/packs/kimi_code/adapter.js';
import { reviewAdapter, reviewRequest } from './support/acpReviewFixtures.js';

const options: acp.SessionConfigOption[] = [{
  type: 'select', id: 'model', name: 'Model', currentValue: 'chosen',
  options: [{ value: 'chosen', name: 'Chosen' }, { value: 'inactive', name: 'Inactive' }],
}];

test('REV-007 bounds final enriched startup and updated catalogs while retaining selected model', async () => {
  let callbacks!: AcpConnectionCallbacks;
  const events: unknown[] = [];
  const adapter = reviewAdapter({
    response: { sessionId: 'native', configOptions: options },
    onCallbacks: (value) => { callbacks = value; },
    onEvent: (event) => events.push(event.event),
    dialect: { enrichModels: () => Array.from({ length: 5000 }, (_, i) => ({
      id: i === 4999 ? 'chosen' : `model-${i}`, displayName: `Model ${i}`, isDefault: false,
      efforts: Array.from({ length: 10 }, (_, n) => ({ id: `effort-${n}`, description: 'choice '.repeat(20) })),
    })) },
  });
  const ready = await adapter.create(reviewRequest);
  adapter.bound(ready.session);
  try {
    assert.ok(Buffer.byteLength(JSON.stringify(ready.models)) <= MAX_MODELS_JSON_BYTES);
    assert.ok(ready.models.some((m) => m.id === 'chosen'));
    await callbacks.onSessionUpdate({ sessionId: 'native', update: { sessionUpdate: 'config_option_update', configOptions: options } });
    const changed = events.find((e) => (e as { kind: string }).kind === 'models_changed') as { models: typeof ready.models };
    assert.ok(changed);
    assert.ok(Buffer.byteLength(JSON.stringify(changed.models)) <= MAX_MODELS_JSON_BYTES);
    assert.ok(changed.models.some((m) => m.id === 'chosen'));
  } finally { await adapter.close(ready.session); }
});

test('REV-007 variant effort indexing reads each model ID a bounded number of times', () => {
  let reads = 0;
  const count = 600;
  const availableModels = Array.from({ length: count }, (_, i) => ({
    get modelId() { reads += 1; return `base-${i}-high`; }, name: `Base ${i}`,
  }));
  const catalog = extractAcpCatalog({
    configOptions: [{ type: 'select', id: 'model', name: 'Model', currentValue: 'base-0',
      options: Array.from({ length: count }, (_, i) => ({ value: `base-${i}`, name: `Base ${i}` })),
    }], sessionModels: { availableModels }, initModels: [],
  });
  assert.equal(catalog.models.length, count);
  assert.deepEqual(catalog.models[0]?.efforts, [{ id: 'high' }]);
  assert.ok(reads < count * 8, `quadratic catalog scans: ${reads} property reads for ${count} entries`);
});

test('REV-025 Kimi never invents unreachable efforts and preserves active native choices on startup and update', async () => {
  for (const thought of [false, true]) {
    let callbacks!: AcpConnectionCallbacks;
    const modelOptions: acp.SessionConfigOption[] = [{ type: 'select', id: 'model', name: 'Model',
      currentValue: 'kimi-for-coding-highspeed', options: [
        { value: 'kimi-for-coding-highspeed', name: 'Highspeed' }, { value: 'kimi-standard', name: 'Standard' },
      ],
    }, ...(thought ? [{ type: 'select' as const, id: 'thinking', name: 'Thinking', currentValue: 'off',
      options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }],
    }] : [])];
    const adapter = reviewAdapter({ dialect: KIMI_CODE_ACP_DIALECT,
      response: { sessionId: 'native', configOptions: modelOptions },
      onCallbacks: (value) => { callbacks = value; },
    });
    const ready = await adapter.create(reviewRequest);
    try {
      const active = ready.models.find((m) => m.id === 'kimi-for-coding-highspeed');
      assert.deepEqual(active?.efforts?.map((e) => e.id), thought ? ['off', 'on'] : undefined);
      if (thought) {
        assert.equal(active?.defaultEffort, 'off');
        assert.deepEqual(ready.models.find((m) => m.id === 'kimi-standard')?.efforts?.map((e) => e.id), ['low', 'high', 'max']);
      }
      await callbacks.onSessionUpdate({ sessionId: 'native', update: { sessionUpdate: 'config_option_update', configOptions: modelOptions } });
      const models = Reflect.get(ready.session, 'models') as Map<string, { efforts?: { id: string }[] }>;
      assert.deepEqual(models.get('kimi-for-coding-highspeed')?.efforts?.map((e) => e.id), thought ? ['off', 'on'] : undefined);
    } finally { await adapter.close(ready.session); }
  }
});
