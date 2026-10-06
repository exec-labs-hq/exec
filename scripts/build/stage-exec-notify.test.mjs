import assert from 'node:assert/strict';
import test from 'node:test';
import { stageOptions } from './stage-exec-notify.mjs';

test('development staging is explicit and the helper is placed in Resources', () => {
  const options = stageOptions([], {});
  assert.equal(options.development, true);
  assert.match(options.output, /resources\/exec-notify\.app$/);
});
test('release staging refuses absent or ad-hoc signing identities', () => {
  assert.throws(() => stageOptions(['--release'], {}), /signing identity/);
  assert.throws(() => stageOptions(['--release'], {APPLE_SIGNING_IDENTITY: '-'}), /signing identity/);
  assert.throws(() => stageOptions([], {EXEC_REQUIRE_SIGNING: '1'}), /signing identity/);
});
test('a configured identity produces the release signing path', () => {
  const options = stageOptions(['--release'], {APPLE_SIGNING_IDENTITY: 'Developer ID fixture'});
  assert.equal(options.development, false);
  assert.equal(options.identity, 'Developer ID fixture');
});
