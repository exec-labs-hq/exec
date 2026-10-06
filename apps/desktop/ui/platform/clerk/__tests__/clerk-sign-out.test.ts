import { afterEach, expect, test, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getClerkClientToken: vi.fn(), signOutClerk: vi.fn(), finishClerkSignOut: vi.fn() }));
vi.mock('../../tauri/auth.js', () => mocks);

afterEach(() => { vi.resetAllMocks(); vi.resetModules(); });

test('provider revocation gets a scoped credential after local cleanup and before finalization', async () => {
  const { signOutDesktopClerk, clerkLogoutCredential } = await import('../clerk-sign-out.js');
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  const order: string[] = [];
  mocks.signOutClerk.mockImplementation(async () => { order.push('local'); return 7; });
  mocks.finishClerkSignOut.mockImplementation(async () => { order.push('finish'); });
  await signOutDesktopClerk(async () => {
    order.push('provider');
    expect(clerkLogoutCredential('DELETE', new URL('https://clerk.example/v1/client/client_1/sessions'))).toBe('restore-token');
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

test('delayed provider completion finalizes its originating logout rather than a newer one', async () => {
  mocks.getClerkClientToken.mockResolvedValue('restore-token');
  mocks.signOutClerk.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const providerStarted = new Promise<void>((resolve) => { started = resolve; });
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const { signOutDesktopClerk } = await import('../clerk-sign-out.js');
  const first = signOutDesktopClerk(async () => { started?.(); await delayed; });
  await providerStarted;
  await signOutDesktopClerk(async () => undefined);
  release?.();
  await first;
  expect(mocks.finishClerkSignOut.mock.calls).toEqual([[8], [7]]);
});
