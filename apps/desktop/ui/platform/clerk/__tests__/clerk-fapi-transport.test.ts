import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clerkFapiRequest: vi.fn(),
}));

vi.mock('../../tauri/auth.js', () => ({
  clerkFapiRequest: mocks.clerkFapiRequest,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

test('the private logout marker is stripped before forwarding headers', async () => {
  mocks.clerkFapiRequest.mockResolvedValue({ status: 200, headers: [], body: '{}' });
  const { installClerkFapiTransport } = await import('../clerk-fapi-transport.js');
  const scope = { __TAURI_INTERNALS__: {}, fetch: vi.fn() } as unknown as typeof globalThis;
  installClerkFapiTransport('pk_test_cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ', { scope });
  await scope.fetch('https://proud-ray-60.clerk.accounts.dev/v1/client/client_1/sessions', {
    method: 'DELETE', headers: { 'X-Exec-Auth-Epoch': '8', 'X-Exec-Auth-Logout': '1', Authorization: 'Bearer scoped-token' },
  });
  expect(mocks.clerkFapiRequest.mock.calls[0]?.[0]).toMatchObject({
    authEpoch: 8, logout: true, headers: [['Authorization', 'Bearer scoped-token']],
  });
});

test('an unfenced FAPI request fails before reaching native services', async () => {
  const { installClerkFapiTransport } = await import('../clerk-fapi-transport.js');
  const scope = { __TAURI_INTERNALS__: {}, fetch: vi.fn() } as unknown as typeof globalThis;
  installClerkFapiTransport('pk_test_cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ', { scope });
  await expect(scope.fetch('https://proud-ray-60.clerk.accounts.dev/v1/client')).rejects.toThrow('Sign-in changed');
  expect(mocks.clerkFapiRequest).not.toHaveBeenCalled();
});

test('the FAPI transport delegates its exact request to the typed auth client', async () => {
  mocks.clerkFapiRequest.mockResolvedValue({ status: 200, headers: [], body: 'native' });
  const { installClerkFapiTransport } = await import('../clerk-fapi-transport.js');
  const scope = {
    __TAURI_INTERNALS__: {},
    fetch: vi.fn(() => Promise.resolve(new Response('browser'))),
  } as unknown as typeof globalThis;
  const publishableKey = 'pk_test_cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ';
  const url = 'https://proud-ray-60.clerk.accounts.dev/v1/client';

  expect(installClerkFapiTransport(publishableKey, { scope })).toBe(true);
  await expect(scope.fetch(url, { headers: { 'X-Exec-Auth-Epoch': '7' } }).then((response) => response.text())).resolves.toBe('native');
  expect(mocks.clerkFapiRequest).toHaveBeenCalledWith({
    method: 'GET',
    url,
    publishableKey,
    authEpoch: 7,
    logout: false,
    headers: [],
    body: null,
  });
});
