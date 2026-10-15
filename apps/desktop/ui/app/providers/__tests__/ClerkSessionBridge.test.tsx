import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClerkSessionBridge } from '../ClerkSessionBridge.js';
import { beginAuthSignOut, captureAuthStorageFailure, clearAuthStorageFailure } from '../../../platform/clerk/clerk-storage-state.js';

const mocks = vi.hoisted(() => ({
  publish: vi.fn(), getToken: vi.fn(), session: {}, user: { id: 'user_1' },
  handlers: new Map<string, () => void>(),
}));
vi.mock('@clerk/react', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, getToken: mocks.getToken }),
  useSession: () => ({ session: mocks.session }),
  useUser: () => ({ user: mocks.user }),
}));
vi.mock('../../../platform/clerk/clerk-native-session.js', () => ({ publishNativeSession: mocks.publish }));
vi.mock('../../../platform/tauri/auth.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/tauri/auth.js')>(),
  clearClerkSession: vi.fn(), getClerkAuthEpoch: vi.fn(), syncClerkSession: vi.fn(),
}));
vi.mock('../../../components/hooks/index.js', () => ({
  useCoreEvent: (event: string, handler: () => void) => { mocks.handlers.set(event, handler); },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => undefined);
  clearAuthStorageFailure();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); mocks.handlers.clear();
  vi.resetAllMocks(); vi.restoreAllMocks(); vi.useRealTimers();
  clearAuthStorageFailure();
});

test('pending logout stops periodic and requested refresh until cleanup finishes', async () => {
  mocks.publish.mockRejectedValue({ code: 'auth_logout_pending' });
  await act(async () => root.render(<ClerkSessionBridge continuous />));
  expect(mocks.publish).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  await act(async () => mocks.handlers.get('auth:refresh-required')?.());
  expect(mocks.publish).toHaveBeenCalledOnce();
});

test('temporary publication failures still retry and recover', async () => {
  mocks.publish.mockRejectedValueOnce({ code: 'auth_storage_save' }).mockResolvedValue({
    token: 'session-token', expiresAt: Math.floor(Date.now() / 1_000) + 600, organizationId: null,
  });
  await act(async () => root.render(<ClerkSessionBridge continuous />));
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(mocks.publish).toHaveBeenCalledTimes(2);
});

test('pending logout observed by native FAPI still pauses when Clerk wraps its error', async () => {
  mocks.publish.mockImplementation(async () => {
    captureAuthStorageFailure({ code: 'auth_logout_pending' });
    throw new Error('Clerk network request failed');
  });
  await act(async () => root.render(<ClerkSessionBridge continuous />));
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  await act(async () => mocks.handlers.get('auth:refresh-required')?.());
  expect(mocks.publish).toHaveBeenCalledOnce();
});

test('an aborted signout restarts refresh even when its scheduled timer elapsed while pending', async () => {
  mocks.publish.mockResolvedValue({
    token: 'session-token', expiresAt: Math.floor(Date.now() / 1_000) + 600, organizationId: null,
  });
  await act(async () => root.render(<ClerkSessionBridge continuous />));
  let finish: () => void = () => undefined;
  await act(async () => { finish = beginAuthSignOut(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(mocks.publish).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(mocks.publish).toHaveBeenCalledTimes(2);
});
