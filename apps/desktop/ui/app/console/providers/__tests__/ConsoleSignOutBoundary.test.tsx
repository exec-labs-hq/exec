const companion = vi.hoisted(() => ({ sync: vi.fn(async () => undefined) }));
vi.mock('../../../../platform/tauri/companion.js', () => ({ companionSync: companion.sync }));
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleSignOutBoundary } from '../ConsoleSignOutBoundary.js';
import { beginAuthSignOut, captureAuthStorageFailure, clearAuthStorageFailure } from '../../../../platform/clerk/clerk-storage-state.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  companion.sync.mockClear();
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearAuthStorageFailure();
});

test('signout detaches authenticated work immediately and leaves recovery mounted', async () => {
  const stop = vi.fn();
  function AccountWork(): React.JSX.Element {
    useEffect(() => stop, []);
    return <p>Account workspace</p>;
  }
  await act(async () => root.render(<><aside>Recovery actions</aside><ConsoleSignOutBoundary><AccountWork /></ConsoleSignOutBoundary></>));
  let finish: () => void = () => undefined;
  await act(async () => { finish = beginAuthSignOut(); });
  expect(stop).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('Account workspace');
  expect(companion.sync).toHaveBeenCalledWith(null);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Signing out...');
  expect(host.textContent).toContain('Recovery actions');
  await act(async () => finish());
  expect(host.textContent).toContain('Account workspace');
});

test('native pending logout keeps the account detached until explicit cleanup', async () => {
  await act(async () => root.render(<ConsoleSignOutBoundary><p>Account workspace</p></ConsoleSignOutBoundary>));
  await act(async () => captureAuthStorageFailure({ code: 'auth_logout_pending' }));
  expect(host.textContent).not.toContain('Account workspace');
  await act(async () => clearAuthStorageFailure());
  expect(host.textContent).toContain('Account workspace');
});
