import { expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { handleClerkFapiRequest } from '../fixtures/clerk-fapi.js';
import { createSeedState } from '../fixtures/seed-state.js';

const publishableKey = 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==';
it.each([
  ['POST', '/v1/client/sessions/sess_e2e_1/tokens'],
  ['DELETE', '/v1/client/sessions?_method=PATCH'],
  ['POST', '/v1/client/sessions?_method=DELETE&_method=PATCH'],
])('does not exempt non-revocation %s %s from the logout fence', async (method, path) => {
  const host = new PlaywrightTauriHost();
  try {
    const authEpoch = await host.invoke('console', 'sign_out_clerk', { publishable_key: publishableKey });
    await expect(host.invoke('console', 'clerk_fapi_request', { request: {
      url: `https://clerk.exec.test${path}`, method, publishableKey, authEpoch, logout: true,
      headers: [['authorization', 'Bearer client_jwt_e2e_1']], body: null,
    } })).rejects.toMatchObject({ code: 'clerk_fapi_forbidden_logout' });
    expect(host.state.fapi.signedIn).toBe(true);
  } finally { await host.dispose(); }
});

it('requires authentication on the session collection as well as its children', () => {
  const result = handleClerkFapiRequest(createSeedState().fapi, {
    url: 'https://clerk.exec.test/v1/client/sessions', method: 'GET', publishableKey,
    authEpoch: 1, logout: false, headers: [], body: null,
  });
  expect(result.status).toBe(401);
});
