import assert from 'node:assert/strict';
import test from 'node:test';

import { clerkTokenExpiresAt, clerkTokenRefreshDelay } from '../ui/shared/clerk-session.js';

function token(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `header.${encoded}.signature`;
}

test('native expiry comes from the Clerk token rather than the long-lived Clerk session', () => {
  assert.equal(clerkTokenExpiresAt(token({ sub: 'user_test123', exp: 1_800_000_000 })), 1_800_000_000);
  assert.throws(() => clerkTokenExpiresAt(token({ sub: 'user_test123' })), /no valid expiry/);
  assert.throws(() => clerkTokenExpiresAt('not-a-jwt'), /invalid Clerk session token/);
});

test('refresh is scheduled from token expiry with skew and a bounded minimum delay', () => {
  assert.equal(clerkTokenRefreshDelay(1_060, 1_000_000), 45_000);
  assert.equal(clerkTokenRefreshDelay(1_005, 1_000_000), 1_000);
});
