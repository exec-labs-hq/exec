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

test('account publication failures reach safe storage status and a read cannot hide them', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockRejectedValueOnce({ code: 'auth_storage_save', message: 'private diagnostic' });
  const auth = await import('../auth.js');
  const storage = await import('../../clerk/clerk-storage-state.js');
  await expect(auth.syncClerkSession({
    token: 'token', expiresAt: 123, authEpoch: 1,
    user: { id: 'user_1', email: '', email_verified: false, display_name: '', given_name: '', family_name: '', avatar_url: '' },
  })).rejects.toMatchObject({ code: 'auth_storage_save' });
  expect(storage.authStorageFailure()).toBe('save');
  mocks.invokeFinite.mockResolvedValue('restore');
  await auth.getClerkClientToken('__clerk_client_jwt', 'pk_test_value');
  expect(storage.authStorageFailure()).toBe('save');
  await auth.saveClerkClientToken('__clerk_client_jwt', 'restore', 1, 'pk_test_value');
  expect(storage.authStorageFailure()).toBeNull();
});

test('credential commands bind the provider and carry the original auth fence', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const auth = await import('../auth.js');
  await auth.getClerkClientToken('__clerk_client_jwt', 'pk_test_value');
  await auth.saveClerkClientToken('__clerk_client_jwt', 'restore', 4, 'pk_test_value');
  await auth.signOutClerk('pk_test_value');
  await auth.finishClerkSignOut(4);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['get_clerk_client_token', { key: '__clerk_client_jwt', publishable_key: 'pk_test_value' }],
    ['save_clerk_client_token', { key: '__clerk_client_jwt', value: 'restore', auth_epoch: 4, publishable_key: 'pk_test_value' }],
    ['sign_out_clerk', { publishable_key: 'pk_test_value' }],
    ['finish_clerk_sign_out', { auth_epoch: 4 }],
  ]);
});

test('a signed-out observation carries its prior user and is canceled when superseded', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(4);
  const { clearClerkSession } = await import('../auth.js');
  await clearClerkSession('user_1');
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('clear_clerk_session', { auth_epoch: 4, expected_user_id: 'user_1' });
  mocks.invokeFinite.mockClear();
  await clearClerkSession(null, () => false);
  expect(mocks.invokeFinite.mock.calls).toEqual([['get_clerk_auth_epoch', undefined]]);
});

test('separate logout operations finish with their own native fences', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValueOnce(7).mockResolvedValueOnce(8).mockResolvedValue(undefined);
  const auth = await import('../auth.js');
  const first = await auth.signOutClerk('pk_test_value');
  const second = await auth.signOutClerk('pk_test_value');
  await auth.finishClerkSignOut(first);
  await auth.finishClerkSignOut(second);
  expect(mocks.invokeFinite.mock.calls.slice(-2)).toEqual([
    ['finish_clerk_sign_out', { auth_epoch: 7 }],
    ['finish_clerk_sign_out', { auth_epoch: 8 }],
  ]);
});

test('a delayed ignored logout finish cannot hide current cleanup recovery', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const auth = await import('../auth.js');
  const storage = await import('../../clerk/clerk-storage-state.js');
  for (const code of ['auth_logout_pending', 'auth_storage_delete']) {
    storage.clearAuthStorageFailure();
    storage.captureAuthStorageFailure({ code });
    const original = storage.authStorageFailure();
    await auth.finishClerkSignOut(7);
    expect(storage.authStorageFailure()).toBe(original);
  }
});

test.each(['read', 'save'] as const)('older %s success preserves the newer failure', async (kind) => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  let resolveOlder!: (value: string | undefined) => void;
  mocks.invokeFinite.mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve; }));
  mocks.invokeFinite.mockRejectedValueOnce({ code: `auth_storage_${kind}` });
  const auth = await import('../auth.js');
  const storage = await import('../../clerk/clerk-storage-state.js');
  const attempt = () => kind === 'read'
    ? auth.getClerkClientToken('__clerk_client_jwt', 'pk_test_value')
    : auth.saveClerkClientToken('__clerk_client_jwt', 'restore', 1, 'pk_test_value');
  const older = attempt();
  await expect(attempt()).rejects.toMatchObject({ code: `auth_storage_${kind}` });
  resolveOlder(kind === 'read' ? 'restore' : undefined);
  await older;
  expect(storage.authStorageFailure()).toBe(kind);
  mocks.invokeFinite.mockResolvedValueOnce(kind === 'read' ? 'restore' : undefined);
  await attempt();
  expect(storage.authStorageFailure()).toBeNull();
});

test('an older logout success preserves newer cleanup failure and pending recovery', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  let resolveOlder!: (value: number) => void;
  mocks.invokeFinite.mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve; }));
  mocks.invokeFinite.mockRejectedValueOnce({ code: 'auth_storage_delete' });
  const auth = await import('../auth.js');
  const storage = await import('../../clerk/clerk-storage-state.js');
  const older = auth.signOutClerk('pk_test_value');
  await expect(auth.signOutClerk('pk_test_value')).rejects.toMatchObject({ code: 'auth_storage_delete' });
  storage.captureAuthStorageFailure({ code: 'auth_logout_pending' });
  resolveOlder(7);
  await older;
  expect(storage.authStorageFailure()).toBe('delete');
  expect(storage.authLogoutPending()).toBe(true);
  mocks.invokeFinite.mockResolvedValueOnce(9);
  await auth.signOutClerk('pk_test_value');
  expect(storage.authStorageFailure()).toBeNull();
  expect(storage.authLogoutPending()).toBe(false);
});

test('a successful credential read cannot complete an unfinished logout', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('restore');
  const auth = await import('../auth.js');
  const storage = await import('../../clerk/clerk-storage-state.js');
  storage.captureAuthStorageFailure({ code: 'auth_logout_pending' });
  storage.captureAuthStorageFailure({ code: 'auth_storage_read' });
  await auth.getClerkClientToken('__clerk_client_jwt', 'pk_test_value');
  expect(storage.authStorageFailure()).toBe('logout_pending');
  expect(storage.authLogoutPending()).toBe(true);
});

test('FAPI preserves the host-locked command and request shape', async () => {
  const response = { status: 200, headers: [['content-type', 'application/json']], body: '{}' };
  mocks.invokeFinite.mockResolvedValue(response);
  const { clerkFapiRequest } = await import('../auth.js');
  const request = {
    method: 'POST',
    url: 'https://clerk.example/v1/client',
    publishableKey: 'pk_test_value',
    authEpoch: 7,
    logout: false,
    headers: [['authorization', 'Bearer client-token']] as [string, string][],
    body: '{"id":"client_1"}',
  };

  await expect(clerkFapiRequest(request)).resolves.toBe(response);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('clerk_fapi_request', { request });
});

test('browser preview retains the OAuth and token-cache mock values', async () => {
  const auth = await import('../auth.js');

  await expect(auth.clerkOAuthCallbackUrl()).resolves.toBe('exec://auth/callback');
  await expect(auth.takeClerkOAuthCallback()).resolves.toBeNull();
  await auth.saveClerkClientToken('client-token', 'cached', 0, 'pk_test_value');
  await expect(auth.getClerkClientToken('client-token', 'pk_test_value')).resolves.toBe('cached');
  await auth.clearClerkClientToken('client-token', 'pk_test_value');
  await expect(auth.getClerkClientToken('client-token', 'pk_test_value')).resolves.toBeNull();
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

  await syncClerkSession({ token: 'header.payload.signature', expiresAt: 1_800_000_000, user, authEpoch: 7 });

  expect(mocks.invokeFinite).toHaveBeenCalledWith('sync_clerk_session', {
    session: {
      token: 'header.payload.signature',
      expires_at: 1_800_000_000,
      auth_epoch: 7,
      user,
    },
  });
});
