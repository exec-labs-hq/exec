import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDocument } from 'yaml';
import { applyEffortToHermesYaml } from '../src/harness-host/packs/hermes/reasoningEffort.js';

for (const width of [1, 4, 6]) {
  test(`REV-012 preserves ${width}-space agent child indentation when adding effort`, () => {
    const indent = ' '.repeat(width);
    const result = applyEffortToHermesYaml(`model: test\nagent:\n${indent}max_iterations: 10\nnext: true\n`, 'HIGH');
    const parsed = parseDocument(result);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.toJS(), { model: 'test', agent: { max_iterations: 10, reasoning_effort: 'high' }, next: true });
    assert.ok(result.includes(`\n${indent}max_iterations: 10\n`));
    assert.ok(result.includes(`\n${indent}reasoning_effort: high\n`));
  });
}

for (const input of ['agent: { max_iterations: 10 }\n', 'agent: {}\n', 'agent: { reasoning_effort: low, max_iterations: 10 }\n']) {
  test(`REV-012 updates inline agent map without duplicate keys: ${input.trim()}`, () => {
    const output = applyEffortToHermesYaml(input, 'high');
    const parsed = parseDocument(output);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.getIn(['agent', 'reasoning_effort']), 'high');
    assert.equal((output.match(/^agent:/gm) ?? []).length, 1);
    if (input.includes('max_iterations')) assert.equal(parsed.getIn(['agent', 'max_iterations']), 10);
  });
}

test('REV-012 modifies direct agent effort while preserving nested and quoted YAML semantics', () => {
  const input = `"agent":\n    nested:\n        reasoning_effort: low\n    max_iterations: 10\nother: { reasoning_effort: off }\n`;
  const output = applyEffortToHermesYaml(input, 'max');
  const parsed = parseDocument(output);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.toJS(), { agent: { nested: { reasoning_effort: 'low' }, max_iterations: 10, reasoning_effort: 'max' }, other: { reasoning_effort: 'off' } });
});

test('REV-012 updates an existing direct effort and retains exact child indentation', () => {
  const output = applyEffortToHermesYaml('agent:\n    reasoning_effort: low\n    max_iterations: 10\n', 'max');
  assert.ok(output.includes('\n    reasoning_effort: max\n'));
  assert.equal(parseDocument(output).getIn(['agent', 'max_iterations']), 10);
  assert.equal((output.match(/reasoning_effort/g) ?? []).length, 1);
});
