import assert from 'node:assert/strict';
import test from 'node:test';

import { derivePublicKeyFromEnv } from '../build/generate-update-manifest.mjs';
import { dryRunKeys } from './dry-run-keys.mjs';

test('dry-run keys are valid, stable per run, and different between runs', () => {
  const a = dryRunKeys('123');
  assert.deepEqual(a, dryRunKeys('123'));
  assert.notDeepEqual(a, dryRunKeys('124'));
  assert.deepEqual(Object.keys(a), ['EXEC_UPDATE_SIGNING_KEY']);
  assert.equal(derivePublicKeyFromEnv('EXEC_UPDATE_SIGNING_KEY', a).length, 44);
  assert.throws(() => dryRunKeys('abc'), /numeric run id/);
});
