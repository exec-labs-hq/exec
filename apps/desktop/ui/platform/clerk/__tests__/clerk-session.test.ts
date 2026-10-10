import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  CLERK_TOKEN_REFRESH_LEAD_SECONDS,
  clerkTokenExpiresAt,
  clerkTokenRefreshDelay,
  createSingleFlightRefresh,
} from '../clerk-session.js';

function token(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `header.${encoded}.signature`;
}

test('native expiry comes from the Clerk token rather than the long-lived Clerk session', () => {
  assert.equal(clerkTokenExpiresAt(token({ sub: 'user_test123', exp: 1_800_000_000 })), 1_800_000_000);
  assert.throws(() => clerkTokenExpiresAt(token({ sub: 'user_test123' })), /no valid expiry/);
  assert.throws(() => clerkTokenExpiresAt('not-a-jwt'), /invalid Clerk session token/);
});

test('refresh is scheduled before the native cloud-admission minimum with a bounded minimum delay', () => {
  // A 60-second Clerk token must refresh with 40 seconds left because native
  // cloud admission refuses tokens at 30 seconds. This ten-second separation
  // absorbs renderer scheduling and IPC handoff without weakening native safety.
  assert.equal(clerkTokenRefreshDelay(1_060, 1_000_000), 20_000);
  assert.equal(clerkTokenRefreshDelay(1_005, 1_000_000), 1_000);
  const nativeSource = readFileSync(
    join(process.cwd(), 'src-tauri/src/cloud_api/gateway.rs'),
    'utf8',
  );
  const nativeMinimum = /MIN_TOKEN_LIFETIME_SECONDS: i64 = (\d+);/.exec(nativeSource);
  assert.ok(nativeMinimum, 'native cloud admission must declare its token lifetime minimum');
  assert.ok(CLERK_TOKEN_REFRESH_LEAD_SECONDS > Number(nativeMinimum[1]));
});

test('a forced refresh queues once behind cached synchronization and then stays single-flight', async () => {
  const calls: boolean[] = [];
  const releases: Array<(value: string) => void> = [];
  const refresh = createSingleFlightRefresh((forced) => {
    calls.push(forced);
    return new Promise<string>((resolve) => releases.push(resolve));
  });

  const initial = refresh(false);
  const forced = refresh(true);
  const duplicateForced = refresh(true);
  assert.deepEqual(calls, [false]);
  assert.strictEqual(forced, duplicateForced);

  releases[0]?.('cached');
  assert.equal(await initial, 'cached');
  await Promise.resolve();
  assert.deepEqual(calls, [false, true]);

  const activeForced = refresh(true);
  const duplicateWhileForced = refresh(true);
  assert.strictEqual(activeForced, duplicateWhileForced);
  releases[1]?.('fresh');
  assert.equal(await forced, 'fresh');
  assert.equal(await activeForced, 'fresh');
  assert.deepEqual(calls, [false, true]);
});
