import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeFinite: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('FAPI preserves the host-locked command and request shape', async () => {
  const response = { status: 200, headers: [['content-type', 'application/json']], body: '{}' };
  mocks.invoke.mockResolvedValue(response);
  const { clerkFapiRequest } = await import('../auth.js');
  const request = {
    method: 'POST',
    url: 'https://clerk.example/v1/client',
    publishableKey: 'pk_test_value',
    headers: [['authorization', 'Bearer client-token']] as [string, string][],
    body: '{"id":"client_1"}',
  };

  await expect(clerkFapiRequest(request)).resolves.toBe(response);
  expect(mocks.invoke).toHaveBeenCalledWith('clerk_fapi_request', { request });
});

test('browser preview retains the OAuth and token-cache mock values', async () => {
  const auth = await import('../auth.js');

  await expect(auth.clerkOAuthCallbackUrl()).resolves.toBe('exec://auth/callback');
  await expect(auth.takeClerkOAuthCallback()).resolves.toBeNull();
  await auth.saveClerkClientToken('client-token', 'cached');
  await expect(auth.getClerkClientToken('client-token')).resolves.toBe('cached');
  await auth.clearClerkClientToken('client-token');
  await expect(auth.getClerkClientToken('client-token')).resolves.toBeNull();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native session publication keeps its command literal and snake_case payload', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const { syncClerkSession } = await import('../auth.js');
  const user = {
    id: 'user_1',
    email: 'ada@example.test',
    email_verified: true,
    first_name: 'Ada',
    last_name: 'Lovelace',
    display_name: 'Ada Lovelace',
    given_name: 'Ada',
    family_name: 'Lovelace',
    avatar_url: 'https://example.test/ada.png',
  };

  await syncClerkSession({ token: 'header.payload.signature', expiresAt: 1_800_000_000, user });

  expect(mocks.invokeFinite).toHaveBeenCalledWith('sync_clerk_session', {
    session: {
      token: 'header.payload.signature',
      expires_at: 1_800_000_000,
      user,
    },
  });
});
