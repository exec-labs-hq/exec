import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { resetAppUpdaterForTests, type AppUpdateSnapshot } from '../../../../platform/tauri/updater.js';
import { SidebarAccountButton } from '../SidebarAccountButton.js';
import { SidebarCollapsedAccount } from '../SidebarCollapsedAccount.js';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: tauri.listen, emit: vi.fn(() => Promise.resolve()) }));
vi.mock('@clerk/react', () => ({
  useClerk: () => ({ openUserProfile: vi.fn() }),
  useUser: () => ({ user: { id: 'user_1', fullName: 'Ada Lovelace', imageUrl: '' } }),
}));

const SIX_HOURS = 6 * 60 * 60 * 1000;

function snapshot(overrides: Partial<AppUpdateSnapshot> = {}): AppUpdateSnapshot {
  return {
    currentVersion: '0.1.0', phase: 'up_to_date', available: null, downloadedBytes: 0, totalBytes: null,
    canInstallInPlace: true, installBlockReason: null, checkedAtMs: Date.now(), failure: null, ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;
const checks = () => tauri.invoke.mock.calls.filter(([command]) => command === 'app_update_check').length;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  resetAppUpdaterForTests();
  tauri.listen.mockImplementation(() => Promise.resolve(() => undefined));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetAppUpdaterForTests();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('shows the update dot and label on both account triggers when an update is available, and nothing when current', async () => {
  tauri.invoke.mockImplementation((command: string) =>
    Promise.resolve(command === 'app_update_status' ? snapshot({ phase: 'idle', checkedAtMs: null }) : snapshot({ phase: 'available' })));
  await act(async () => root.render(<SidebarAccountButton />));
  expect(host.querySelector('[data-testid="account-update-dot"]')).not.toBeNull();
  expect(host.querySelector('button')?.getAttribute('title')).toContain('update available');
  await act(async () => root.render(<SidebarCollapsedAccount />));
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Account and settings, update available');

  resetAppUpdaterForTests();
  tauri.invoke.mockImplementation(() => Promise.resolve(snapshot()));
  await act(async () => root.render(<SidebarCollapsedAccount key="current" />));
  expect(host.querySelector('[data-testid="account-update-dot"]')).toBeNull();
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Account and settings');
});

test('checks at startup without Settings open, then re-checks on focus only once the last check is stale', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-07T09:00:00Z'));
  tauri.invoke.mockImplementation(() => Promise.resolve(snapshot({ phase: 'idle', checkedAtMs: null })));
  await act(async () => root.render(<SidebarCollapsedAccount />));
  expect(checks()).toBe(1);

  tauri.invoke.mockImplementation(() => Promise.resolve(snapshot({ phase: 'up_to_date', checkedAtMs: Date.now() })));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(checks()).toBe(1);

  vi.setSystemTime(Date.now() + SIX_HOURS + 1000);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(checks()).toBe(2);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(checks()).toBe(2);
});
