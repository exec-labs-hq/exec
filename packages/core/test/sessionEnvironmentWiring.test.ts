import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const packs = new URL('../src/harness-host/packs/', import.meta.url);

/** Every pack that builds a child environment must do it through one helper. */
test('every pack that receives a delegation environment builds its child environment with the plan folder', () => {
  const adapters = readdirSync(packs)
    .map((name) => ({ name, source: readSource(new URL(`${name}/adapter.ts`, packs)) }))
    .filter(({ source }) => source !== null && /request\.delegationEnvironment/.test(source));
  assert.ok(adapters.length >= 7, 'the delegation-aware packs were not found');
  for (const { name, source } of adapters) {
    assert.match(source ?? '', /sessionEnvironmentForChild\(/, `${name} must use sessionEnvironmentForChild`);
    assert.match(source ?? '', /request\.planningEnvironment/, `${name} must pass the planning environment`);
    assert.doesNotMatch(source ?? '', /delegationEnvironmentForChild\(/, `${name} must not bypass the helper`);
  }
});

function readSource(url: URL): string | null {
  try {
    return readFileSync(url, 'utf8');
  } catch {
    return null;
  }
}
