import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyVendorFailure, sanitizeVendorErrorMessage } from '../src/harness-host/vendorErrorMessage.js';

for (const sensitive of [
  '/Users/alex/.config/provider/auth.json', '/home/alex/.provider/token',
  '/private/var/folders/account/config', '/var/run/provider/socket', '/tmp/provider/session',
  'C:\\Users\\alex\\provider\\auth.json', 'sk-fixture-secret-value',
  'ghp_fixtureSecret1234', 'ghu_fixtureSecret1234', 'github_pat_fixtureSecret1234',
  'AIzaFixtureSecret1234', 'Bearer fixture.secret.token',
]) {
  test(`vendor guidance redacts ${sensitive.split(/[\\/]/)[0] || 'local path'}`, () => {
    const message = sanitizeVendorErrorMessage(`Your credit balance is too low. Details: ${sensitive}`, 'Hermes');
    assert.match(message, /credit balance is too low/i);
    assert.ok(!message.includes(sensitive), 'sensitive diagnostic must not survive');
  });
}

for (const raw of [
  "EACCES: permission denied, open '/Users/Alex Smith/.hermes/config.yaml'",
  'Error: ENOENT: no such file or directory, open /tmp/provider/config',
  'spawn /home/alex/bin/provider ENOENT',
  'Failed to read /private/var/provider/config: permission denied',
  'EPERM: operation not permitted, open C:\\Users\\alex\\auth.json',
]) {
  test('local operating-system details use reviewed recovery copy', () => {
    const fallback = 'Hermes could not start. Check its settings and try again.';
    const failure = classifyVendorFailure(raw, 'Hermes', fallback);
    assert.equal(failure.code, 'native_protocol_error');
    assert.equal(failure.message, fallback);
  });
}

test('safe billing URL, auth guidance, and quota remain actionable', () => {
  const billing = classifyVendorFailure('Your credit balance is too low. Check https://provider.example/account/credits.', 'Hermes', 'Try again.');
  assert.match(billing.message, /https:\/\/provider\.example\/account\/credits/);
  const auth = classifyVendorFailure('Failed to authenticate: OAuth session expired', 'Hermes', 'Try again.');
  assert.equal(auth.code, 'needs_sign_in');
  assert.match(auth.message, /OAuth session expired/);
  const quota = classifyVendorFailure('429 Too many requests. Wait a moment.', 'Hermes', 'Try again.');
  assert.equal(quota.code, 'capacity_exhausted');
  assert.match(quota.message, /Wait a moment/);
});
