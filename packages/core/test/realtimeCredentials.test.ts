/**
 * RealtimeCredentials (feature 2026-07-27-realtime-voice-host, T12 client).
 * Voice Input Host authenticates with its access token and receives only the
 * ephemeral secret; a non-2xx response is surfaced as an error.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeCredentials } from '../src/voice/realtime/credentials.js';

const tokens = { require: async () => ({ token: 'access-abc', generation: 17 }) };

test('mint posts with the access token and returns the ephemeral secret', async () => {
  let seenAuth = '';
  let seenMethod = '';
  let seenBody = '';
  const fetchImpl = (async (_url: any, init: any) => {
    seenAuth = init.headers.Authorization;
    seenMethod = init.method;
    seenBody = init.body;
    return { ok: true, json: async () => ({ value: 'ek_x', expiresAt: 123, model: 'gpt-realtime', voice: 'ash' }) };
  }) as unknown as typeof fetch;
  const creds = new RealtimeCredentials({ baseURL: 'http://api/', tokens, fetchImpl });
  const secret = await creds.mint({ model: 'gpt-realtime', voice: 'ash' });
  assert.equal(seenMethod, 'POST');
  assert.equal(seenAuth, 'Bearer access-abc');
  assert.equal(secret.value, 'ek_x');
  assert.equal(secret.model, 'gpt-realtime');
  assert.equal(secret.authGeneration, 17, 'ephemeral secrets retain the native admission used to mint them');
  assert.deepEqual(JSON.parse(seenBody), { model: 'gpt-realtime', voice: 'ash' });
});

test('a non-ok response is an error, not a fake secret', async () => {
  const fetchImpl = (async () => ({ ok: false, status: 502, json: async () => ({}) })) as unknown as typeof fetch;
  const creds = new RealtimeCredentials({ baseURL: 'http://api', tokens, fetchImpl });
  await assert.rejects(() => creds.mint(), /unavailable/);
});
