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
  await expect(scope.fetch(url).then((response) => response.text())).resolves.toBe('native');
  expect(mocks.clerkFapiRequest).toHaveBeenCalledWith({
    method: 'GET',
    url,
    publishableKey,
    headers: [],
    body: null,
  });
});
