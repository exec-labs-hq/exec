import { afterEach, expect, test, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getClerkClientToken: vi.fn(), signOutClerk: vi.fn(), finishClerkSignOut: vi.fn() }));
vi.mock('../../tauri/auth.js', () => mocks);

afterEach(() => { vi.resetAllMocks(); vi.resetModules(); });

test('pinned Clerk removeSessions DELETE route receives the logout exemption', async () => {
  const { isClerkLogoutRequest } = await import('../clerk-sign-out.js');
  expect(isClerkLogoutRequest('DELETE', new URL('https://clerk.example/v1/client/sessions'))).toBe(true);
  expect(isClerkLogoutRequest('GET', new URL('https://clerk.example/v1/client/sessions'))).toBe(false);
  expect(isClerkLogoutRequest('DELETE', new URL('https://clerk.example/v1/client/sessions/'))).toBe(false);
});

test('provider revocation gets a scoped credential after local cleanup and before finalization', async () => {
  const { signOutDesktopClerk, clerkLogoutCredential } = await import('../clerk-sign-out.js');
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  const order: string[] = [];
  mocks.signOutClerk.mockImplementation(async () => { order.push('local'); return 7; });
  mocks.finishClerkSignOut.mockImplementation(async () => { order.push('finish'); });
  await signOutDesktopClerk(async () => {
    order.push('provider');
    expect(clerkLogoutCredential('DELETE', new URL('https://clerk.example/v1/client/client_1/sessions'))).toBe('restore-token');
    expect(clerkLogoutCredential('DELETE', new URL('https://clerk.example/v1/client/sessions'))).toBe('restore-token');
    expect(clerkLogoutCredential('GET', new URL('https://clerk.example/v1/client'))).toBeNull();
    expect(clerkLogoutCredential('POST', new URL('https://clerk.example/v1/client/sign_ins'))).toBeNull();
  });
  expect(order).toEqual(['local', 'provider', 'finish']);
  expect(mocks.finishClerkSignOut).toHaveBeenCalledWith(7);
  expect(clerkLogoutCredential('DELETE', new URL('https://clerk.example/v1/client'))).toBeNull();
});

test('offline provider revocation still finalizes a successful local logout', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  mocks.signOutClerk.mockResolvedValue(8);
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  await signOutDesktopClerk(async () => { throw new Error('network'); });
  expect(mocks.finishClerkSignOut).toHaveBeenCalledOnce();
  expect(mocks.finishClerkSignOut).toHaveBeenCalledWith(8);
  vi.restoreAllMocks();
});

test('failed local cleanup never starts provider revocation', async () => {
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  mocks.signOutClerk.mockRejectedValue({ code: 'auth_storage_delete' });
  const provider = vi.fn();
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  await expect(signOutDesktopClerk(provider)).rejects.toMatchObject({ code: 'auth_storage_delete' });
  expect(provider).not.toHaveBeenCalled();
  expect(mocks.finishClerkSignOut).not.toHaveBeenCalled();
});

test('overlapping signout callers share one revocation and retain its credential', async () => {
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  mocks.signOutClerk.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const providerStarted = new Promise<void>((resolve) => { started = resolve; });
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  const { clerkLogoutCredential } = await import('../clerk-sign-out.js');
  const { authLogoutPending } = await import('../clerk-storage-state.js');
  const first = signOutDesktopClerk(async () => { started?.(); await delayed; });
  await providerStarted;
  const secondProvider = vi.fn(async () => undefined);
  const second = signOutDesktopClerk(secondProvider);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const credential = clerkLogoutCredential('DELETE', new URL('https://clerk.example/v1/client'));
  expect(authLogoutPending()).toBe(true);
  release?.();
  await Promise.all([first, second]);
  expect(authLogoutPending()).toBe(false);
  expect(credential).toBe('restore-token');
  expect(secondProvider).not.toHaveBeenCalled();
  expect(mocks.getClerkClientToken).toHaveBeenCalledOnce();
  expect(mocks.signOutClerk).toHaveBeenCalledOnce();
  expect(mocks.finishClerkSignOut.mock.calls).toEqual([[7]]);
});

test('logout pauses authenticated work before credential lookup until native finalization completes', async () => {
  const { authLogoutPending } = await import('../clerk-storage-state.js');
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  let release: (() => void) | undefined;
  mocks.getClerkClientToken.mockImplementation(async () => {
    expect(authLogoutPending()).toBe(true);
    return 'restore-token';
  });
  mocks.signOutClerk.mockResolvedValue(9);
  mocks.finishClerkSignOut.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  const completion = signOutDesktopClerk(async () => { expect(authLogoutPending()).toBe(true); });
  expect(authLogoutPending()).toBe(true);
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(authLogoutPending()).toBe(true);
  release?.();
  await completion;
  expect(authLogoutPending()).toBe(false);
});

test('delayed revocation still finalizes its own epoch when explicit reset starts a newer logout', async () => {
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  mocks.signOutClerk.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const providerStarted = new Promise<void>((resolve) => { started = resolve; });
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  const { resetClerkDesktopClient } = await import('../clerk-desktop-bridge.js');
  const first = signOutDesktopClerk(async () => { started?.(); await delayed; });
  await providerStarted;
  await resetClerkDesktopClient();
  release?.();
  await first;
  expect(mocks.finishClerkSignOut.mock.calls).toEqual([[8], [7]]);
});

test('a new signout can retry after a previous cleanup attempt fails', async () => {
  mocks.getClerkClientToken.mockResolvedValue(null);
  mocks.signOutClerk.mockRejectedValueOnce({ code: 'auth_storage_delete' }).mockResolvedValueOnce(11);
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  const provider = vi.fn(async () => undefined);
  await expect(signOutDesktopClerk(provider)).rejects.toMatchObject({ code: 'auth_storage_delete' });
  await signOutDesktopClerk(provider);
  expect(mocks.signOutClerk).toHaveBeenCalledTimes(2);
  expect(provider).toHaveBeenCalledOnce();
  expect(mocks.finishClerkSignOut.mock.calls).toEqual([[11]]);
});

test('failed local cleanup releases local intent while native logout recovery remains fenced', async () => {
  const { authLogoutPending, captureAuthStorageFailure, clearAuthStorageFailure } = await import('../clerk-storage-state.js');
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  mocks.getClerkClientToken.mockResolvedValue(null);
  mocks.signOutClerk.mockImplementation(async () => {
    captureAuthStorageFailure({ code: 'auth_logout_pending' });
    throw { code: 'auth_storage_delete' };
  });
  await expect(signOutDesktopClerk(vi.fn())).rejects.toMatchObject({ code: 'auth_storage_delete' });
  expect(authLogoutPending()).toBe(true);
  clearAuthStorageFailure();
  expect(authLogoutPending()).toBe(false);
});

test('a failed durable cleanup stays fenced without waiting for a subsequent auth request', async () => {
  const { authLogoutPending, captureAuthStorageFailure, clearAuthStorageFailure } = await import('../clerk-storage-state.js');
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  mocks.getClerkClientToken.mockResolvedValue(null);
  mocks.signOutClerk.mockResolvedValue(10);
  mocks.finishClerkSignOut.mockImplementation(async () => {
    captureAuthStorageFailure({ code: 'auth_storage_delete' });
    throw { code: 'auth_storage_delete' };
  });
  await expect(signOutDesktopClerk(vi.fn(async () => undefined))).rejects.toMatchObject({ code: 'auth_storage_delete' });
  expect(authLogoutPending()).toBe(true);
  clearAuthStorageFailure();
  expect(authLogoutPending()).toBe(false);
});
