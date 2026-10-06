import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClerkStorageNotice } from '../ClerkStorageNotice.js';
import { captureAuthStorageFailure, clearAuthStorageFailure } from '../clerk-storage-state.js';
const mocks = vi.hoisted(() => ({ reset: vi.fn() }));
vi.mock('../clerk-desktop-bridge.js', () => ({ resetClerkDesktopClient: mocks.reset }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clearAuthStorageFailure();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); clearAuthStorageFailure();
  vi.resetAllMocks(); vi.restoreAllMocks();
});

test('read failures show safe recovery copy with an explicit reset action', async () => {
  captureAuthStorageFailure({ code: 'auth_storage_read', message: 'diagnostic token=sensitive' });
  await act(async () => root.render(<ClerkStorageNotice />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't read your saved sign-in");
  expect(host.textContent).toContain('Reset saved sign-in');
  expect(host.textContent).not.toContain('sensitive');
});

test('stale work does not create a persistent storage warning', async () => {
  captureAuthStorageFailure({ code: 'auth_stale' });
  await act(async () => root.render(<ClerkStorageNotice />));
  expect(host.textContent).toBe('');
});

test('a failed logout retries durable cleanup before reloading the window', async () => {
  mocks.reset.mockRejectedValue(new Error('cannot remove'));
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
  captureAuthStorageFailure({ code: 'auth_storage_delete' });
  await act(async () => root.render(<ClerkStorageNotice />));
  const retry = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Try again');
  await act(async () => retry?.click());
  expect(mocks.reset).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

test('pending logout restored after a renderer reload offers cleanup, not another auth retry', async () => {
  mocks.reset.mockRejectedValue(new Error('cannot remove'));
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
  captureAuthStorageFailure({ code: 'auth_logout_pending' });
  await act(async () => root.render(<ClerkStorageNotice />));
  expect(host.textContent).toContain('Finish signing out to continue.');
  const finish = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Finish signing out');
  await act(async () => finish?.click());
  expect(mocks.reset).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

test('pending admission preserves the original delete failure and its recovery action', async () => {
  captureAuthStorageFailure({ code: 'auth_storage_delete' });
  captureAuthStorageFailure({ code: 'auth_logout_pending' });
  await act(async () => root.render(<ClerkStorageNotice />));
  expect(host.textContent).toContain("Couldn't remove your saved sign-in");
  expect(host.textContent).toContain('Try again');
});

test('delayed ordinary storage errors cannot replace pending logout cleanup with reload', async () => {
  mocks.reset.mockRejectedValue(new Error('cannot remove'));
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
  captureAuthStorageFailure({ code: 'auth_logout_pending' });
  captureAuthStorageFailure({ code: 'auth_storage_read' });
  await act(async () => root.render(<ClerkStorageNotice />));
  expect(host.textContent).toContain('Finish signing out to continue.');
  const finish = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Finish signing out');
  await act(async () => finish?.click());
  expect(mocks.reset).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});
