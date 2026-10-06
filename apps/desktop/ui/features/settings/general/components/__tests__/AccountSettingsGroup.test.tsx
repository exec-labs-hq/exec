import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountSettingsGroup } from '../AccountSettingsGroup.js';

const mocks = vi.hoisted(() => ({ nativeSignOut: vi.fn(), signOut: vi.fn(), finish: vi.fn() }));
vi.mock('@clerk/react', () => ({
  useClerk: () => ({ openUserProfile: vi.fn(), signOut: mocks.signOut }),
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: { fullName: 'Ada', primaryEmailAddress: null } }),
}));
vi.mock('../../../../../platform/tauri/auth.js', () => ({
  signOutClerk: mocks.nativeSignOut,
  finishClerkSignOut: mocks.finish,
  getClerkClientToken: vi.fn(async () => 'restore-token'),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.nativeSignOut.mockResolvedValue(7);
  mocks.signOut.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

test('sign-out removes native credentials before contacting the provider', async () => {
  const order: string[] = [];
  mocks.nativeSignOut.mockImplementation(async () => { order.push('native'); return 7; });
  mocks.signOut.mockImplementation(async () => { order.push('provider'); });
  await act(async () => root.render(<AccountSettingsGroup />));
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Sign out');
  await act(async () => button?.click());
  expect(order).toEqual(['native', 'provider']);
  const callback = mocks.signOut.mock.calls[0]?.[0];
  expect(callback).toBeTypeOf('function');
  await expect(callback()).resolves.toBeUndefined();
});

test('failed native cleanup is visible and preserves provider state for retry', async () => {
  mocks.nativeSignOut.mockRejectedValue(new Error('private diagnostic'));
  await act(async () => root.render(<AccountSettingsGroup />));
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Sign out');
  await act(async () => button?.click());
  expect(mocks.signOut).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't remove your saved sign-in");
  expect(host.textContent).not.toContain('private diagnostic');
});
