import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterError } from '../src/harness-host/adapter.js';
import { openCodeV2Dialect } from '../src/harness-host/packs/opencode/v2Adapter.js';
import { openCodeV2Environment, TOOL_FREE_AGENT } from '../src/harness-host/packs/opencode/v2Environment.js';

test('tool-free OpenCode uses a dedicated deny-all agent and hard-denies tool use without writing config', () => {
  const config = { model: 'fixture/test', providers: { fixture: { settings: { apiKey: 'private-fixture' } } },
    agents: { reviewer: { mode: 'primary' } }, permissions: [{ action: '*', resource: '*', effect: 'allow' }],
    policies: [{ action: 'provider.use', resource: 'fixture', effect: 'allow' }] };
  const content = JSON.stringify(config);
  const env = openCodeV2Environment({ OPENCODE_CONFIG_CONTENT: content, UNRELATED_SECRET: 'private' }, true);
  const merged = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  assert.equal(merged.default_agent, TOOL_FREE_AGENT);
  assert.equal(merged.agents[TOOL_FREE_AGENT].steps, 1, 'the only model step must prevent native tool execution');
  assert.deepEqual(merged.agents[TOOL_FREE_AGENT].permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
  assert.deepEqual(merged.policies.at(-1), { action: 'tool.use', resource: '*', effect: 'deny' });
  assert.deepEqual(merged.permissions.at(-1), { action: '*', resource: '*', effect: 'deny' });
  assert.deepEqual(merged.providers, config.providers);
  assert.deepEqual(merged.agents.reviewer, config.agents.reviewer);
  assert.equal(env.OPENCODE_CONFIG_PROJECT_DISABLE, '1');
  assert.equal(env.UNRELATED_SECRET, undefined);
  assert.equal(content, JSON.stringify(config));
  assert.equal(openCodeV2Dialect(true).skipPlanModeWhenToolFree, true, 'plan mode must not replace the deny-all agent');
});

for (const content of ['[]', 'null', '{invalid', '"secret-fixture"', ' '.repeat(256 * 1024 + 1)]) {
  test('unsafe tool-free config fails closed without echoing content', () => {
    assert.throws(() => openCodeV2Environment({ OPENCODE_CONFIG_CONTENT: content }, true), error =>
      error instanceof AdapterError && error.code === 'invalid_request' && !error.message.includes('secret-fixture'));
  });
}

test('normal V2 sessions preserve native config unchanged and never inherit unrelated secrets', () => {
  const content = '{"model":"fixture/test"}';
  assert.deepEqual(openCodeV2Environment({ OPENCODE_CONFIG_CONTENT: content, OTHER_KEY: 'secret' }),
    { OPENCODE_CONFIG_CONTENT: content });
  assert.deepEqual(openCodeV2Environment({}), {});
});
