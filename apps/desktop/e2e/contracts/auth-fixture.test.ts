import { describe, expect, test } from 'vitest';
import type { ClerkFapiRequest } from '../../ui/platform/tauri/auth.js';
import { handleClerkFapiRequest } from '../fixtures/clerk-fapi.js';
import { createSeedState } from '../fixtures/seed-state.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const publishableKey = 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==';

function request(path = '/v1/client', headers: [string, string][] = [], method = 'GET'): ClerkFapiRequest {
  return {
    url: `https://clerk.exec.test${path}`,
    method,
    publishableKey,
    authEpoch: 1,
    logout: false,
    headers,
    body: null,
  };
}

describe('native Clerk fixture credential boundaries', () => {
  test.each([{ headers: [] }, { headers: [['authorization', 'Bearer wrong-token']] }])(
    'client without a matching credential stays anonymous: %j',
    ({ headers }) => {
      const state = createSeedState().fapi;
      const response = handleClerkFapiRequest(state, request('/v1/client', headers as [string, string][]));
      expect(JSON.parse(response.body).response.sessions).toEqual([]);
      expect(response.headers.some(([name]) => name.toLowerCase() === 'authorization')).toBe(false);
      expect(state.signedIn).toBe(true);
    },
  );

  test.each([
    ['authorization', 'Bearer client_jwt_e2e_1'],
    ['Authorization', 'Bearer client_jwt_e2e_1'],
    ['cookie', 'other=value; __client=client_jwt_e2e_1'],
  ])('matching %s credential restores the remote client', (name, value) => {
    const state = createSeedState().fapi;
    const response = handleClerkFapiRequest(state, request('/v1/client', [[name, value]]));
    expect(JSON.parse(response.body).response.sessions).toHaveLength(1);
    expect(response.headers).toContainEqual(['authorization', 'Bearer client_jwt_e2e_1']);
  });

  test.each([
    ['/v1/me', 'GET'],
    ['/v1/client/sessions/sess_e2e_1/tokens', 'POST'],
    ['/v1/client/sessions/sess_e2e_1/touch', 'POST'],
    ['/v1/client/sessions/sess_e2e_1/remove', 'POST'],
    ['/v1/client/sessions', 'DELETE'],
  ])('protected %s requires a matching client credential', (path, method) => {
    const state = createSeedState().fapi;
    const response = handleClerkFapiRequest(state, request(path, [], method));
    expect(response.status).toBe(401);
    expect(response.headers.some(([name]) => name === 'authorization')).toBe(false);
    expect(state.signedIn).toBe(true);
  });

  test('OAuth callback exchange issues a usable credential without an existing bearer', () => {
    const state = createSeedState({ signedIn: false }).fapi;
    const response = handleClerkFapiRequest(state, request('/v1/client/sign_ins/sia_e2e_1?rotating_token_nonce=nonce_e2e_1'));
    expect(response.status).toBe(200);
    expect(response.headers).toContainEqual(['authorization', 'Bearer client_jwt_e2e_1']);
    const restored = handleClerkFapiRequest(state, request('/v1/client', [['authorization', 'Bearer client_jwt_e2e_1']]));
    expect(JSON.parse(restored.body).response.sessions).toHaveLength(1);
  });

  test('offline provider revocation preserves remote session through local logout and reload', async () => {
    const host = new PlaywrightTauriHost();
    try {
      host.state.fapi.offlineRevocationFailure = true;
      const epoch = await host.invoke('console', 'sign_out_clerk', { publishable_key: publishableKey });
      expect(host.state.fapi.signedIn).toBe(true);
      expect(host.state.auth.clientTokens.size).toBe(0);
      const revoke = handleClerkFapiRequest(host.state.fapi, request(
        '/v1/client/sessions?_method=DELETE', [['authorization', 'Bearer client_jwt_e2e_1']], 'POST',
      ));
      expect(revoke.status).toBe(503);
      await host.invoke('console', 'finish_clerk_sign_out', { auth_epoch: epoch });
      expect(host.state.auth.logoutPending).toBe(false);
      expect(host.state.fapi.signedIn).toBe(true);
      const reload = handleClerkFapiRequest(host.state.fapi, request());
      expect(JSON.parse(reload.body).response.sessions).toEqual([]);
      expect(host.state.auth.session).toBeNull();
    } finally {
      await host.dispose();
    }
  });
});
