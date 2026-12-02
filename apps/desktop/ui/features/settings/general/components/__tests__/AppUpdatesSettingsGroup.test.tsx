import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import { setOssModeForTests } from '../../../../../platform/oss/oss-mode.js';
import { EVENTS } from '../../../../../platform/tauri/event-contract.js';
import { resetAppUpdaterForTests, type AppUpdateSnapshot } from '../../../../../platform/tauri/updater.js';
import { SettingsNavigation } from '../../../components/SettingsNavigation.js';
import { GeneralSettingsPage } from '../../GeneralSettingsPage.js';
import { AppUpdatesSettingsGroup } from '../AppUpdatesSettingsGroup.js';

const tauriMocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: tauriMocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: tauriMocks.listen,
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock('@clerk/react', () => ({
  useClerk: () => ({ openUserProfile: vi.fn(), signOut: vi.fn() }),
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: {
      fullName: 'Ada Lovelace',
      primaryEmailAddress: { emailAddress: 'ada@exec.example', verification: { status: 'verified' } },
    },
  }),
}));
vi.mock('../../../../notifications/public.js', () => ({
  useNotifications: () => ({ summary: { unread: 0 } }),
  badgeLabel: () => null,
}));

function makeSnapshot(overrides: Partial<AppUpdateSnapshot> = {}): AppUpdateSnapshot {
  return {
    currentVersion: '0.1.0',
    phase: 'up_to_date',
    available: null,
    downloadedBytes: 0,
    totalBytes: null,
    canInstallInPlace: true,
    installBlockReason: null,
    checkedAtMs: 1_700_000_000_000,
    failure: null,
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;
let emitUpdateEvent: ((payload: AppUpdateSnapshot) => void) | null = null;

function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (btn) => btn.textContent?.trim() === label,
  );
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  resetAppUpdaterForTests();
  emitUpdateEvent = null;

  tauriMocks.listen.mockImplementation((eventName: string, handler: (e: { payload: AppUpdateSnapshot }) => void) => {
    if (eventName === EVENTS.appUpdateStatus) emitUpdateEvent = (payload) => handler({ payload });
    return Promise.resolve(() => { emitUpdateEvent = null; });
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  setOssModeForTests(null);
  await act(async () => root.unmount());
  host.remove();
  resetAppUpdaterForTests();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  document.querySelectorAll('[data-exec-toast]').forEach((node) => node.remove());
  vi.clearAllMocks();
});

test('renders up-to-date status in GeneralSettingsPage and checks explicitly without toasting silent failures', async () => {
  setOssModeForTests(false);
  const toasts: string[] = [];
  const offToast = onToastDispatchedForTest((event) => toasts.push(event.body));

  tauriMocks.invoke.mockImplementation((command: string) => {
    if (command === 'app_update_status') return Promise.resolve(makeSnapshot({ phase: 'idle', checkedAtMs: null }));
    if (command === 'app_update_check') {
      return Promise.resolve(makeSnapshot({
        phase: 'idle',
        failure: { message: "Couldn't check for updates. Try again.", retryable: true },
      }));
    }
    return Promise.resolve(null);
  });

  await act(async () => root.render(<GeneralSettingsPage />));
  expect(host.textContent).toContain('Software update');
  expect(host.textContent).toContain('Exec 0.1.0');
  expect(toasts).toHaveLength(0);

  tauriMocks.invoke.mockResolvedValue(makeSnapshot({ phase: 'up_to_date' }));
  await act(async () => buttonByText('Check for updates')?.click());

  expect(host.textContent).toContain('Up to date');
  expect(host.textContent).toContain('Exec is up to date.');
  offToast();
});

test('shows Updates available pill, release notes, General nav Update badge, and starts install', async () => {
  const availableSnapshot = makeSnapshot({
    phase: 'available',
    available: {
      version: '0.2.0',
      pubDate: '2026-12-02T00:00:00Z',
      notes: 'Faster cold boot and signed automatic updates.',
      totalBytes: 100_000_000,
    },
    totalBytes: 100_000_000,
  });

  tauriMocks.invoke.mockImplementation((command: string) => {
    if (command === 'app_update_install') {
      return Promise.resolve(makeSnapshot({ ...availableSnapshot, phase: 'downloading', downloadedBytes: 0 }));
    }
    return Promise.resolve(availableSnapshot);
  });

  await act(async () => {
    root.render(
      <>
        <SettingsNavigation activeTab="general" onTabChange={vi.fn()} />
        <AppUpdatesSettingsGroup />
      </>,
    );
  });

  expect(host.textContent).toContain('Updates available');
  expect(host.textContent).toContain('Exec 0.2.0 is available');
  expect(host.textContent).toContain('Faster cold boot and signed automatic updates.');

  const generalTab = host.querySelector<HTMLButtonElement>('#settings-tab-general')!;
  expect(generalTab.querySelector('span[aria-hidden="true"]')?.textContent).toBe('Update');
  const descId = generalTab.getAttribute('aria-describedby')!;
  expect(host.querySelector(`#${CSS.escape(descId)}`)?.textContent).toBe('Update available');

  await act(async () => buttonByText('Update and restart')?.click());
  expect(tauriMocks.invoke).toHaveBeenCalledWith('app_update_install', undefined);
  expect(host.textContent).toContain('Updating to Exec 0.2.0');
  expect(host.textContent).toContain('Downloading...');
});

test('streams live download percentage via app:update-status and cancels cleanly', async () => {
  const available = { version: '0.2.0', pubDate: null, notes: null, totalBytes: 80_000_000 };
  tauriMocks.invoke.mockImplementation((command: string) => {
    if (command === 'app_update_status') {
      return Promise.resolve(makeSnapshot({
        phase: 'downloading',
        available,
        downloadedBytes: 10_000_000,
        totalBytes: 80_000_000,
      }));
    }
    if (command === 'app_update_cancel') {
      return Promise.resolve(makeSnapshot({ phase: 'available', available, totalBytes: 80_000_000 }));
    }
    return Promise.resolve(makeSnapshot());
  });

  await act(async () => root.render(<AppUpdatesSettingsGroup />));
  expect(host.textContent).toContain('Downloading update - 13%');

  await act(async () => {
    emitUpdateEvent?.(makeSnapshot({
      phase: 'downloading',
      available,
      downloadedBytes: 40_000_000,
      totalBytes: 80_000_000,
    }));
  });
  expect(host.textContent).toContain('Downloading update - 50%');

  await act(async () => buttonByText('Cancel')?.click());
  expect(tauriMocks.invoke).toHaveBeenCalledWith('app_update_cancel', undefined);
  expect(host.textContent).toContain('Exec 0.2.0 is available');
  expect(buttonByText('Update and restart')).toBeDefined();
});

test('explains mounted DMG block reason and hides Update and restart action', async () => {
  tauriMocks.invoke.mockResolvedValue(makeSnapshot({
    phase: 'available',
    available: { version: '0.2.0', pubDate: null, notes: 'Release notes.', totalBytes: 50_000_000 },
    canInstallInPlace: false,
    installBlockReason: 'mounted_dmg',
  }));

  await act(async () => root.render(<AppUpdatesSettingsGroup />));
  expect(host.textContent).toContain('Move Exec to Applications before installing this update.');
  expect(buttonByText('Check again')).toBeDefined();
  expect(buttonByText('Update and restart')).toBeUndefined();
});

test('dispatches toast-only errors on explicit check or mid-download failure while keeping retry controls', async () => {
  const toasts: Array<{ body: string; uniqueID: string }> = [];
  const offToast = onToastDispatchedForTest((event) => toasts.push({ body: event.body, uniqueID: event.uniqueID }));
  const available = { version: '0.2.0', pubDate: null, notes: null, totalBytes: 50_000_000 };

  tauriMocks.invoke.mockImplementation((command: string) => {
    if (command === 'app_update_status') return Promise.resolve(makeSnapshot());
    if (command === 'app_update_check') return Promise.reject(new Error('network_offline'));
    if (command === 'app_update_install') {
      return Promise.resolve(makeSnapshot({ phase: 'downloading', available, totalBytes: 50_000_000 }));
    }
    return Promise.resolve(makeSnapshot());
  });

  await act(async () => root.render(<AppUpdatesSettingsGroup />));
  await act(async () => buttonByText('Check for updates')?.click());
  expect(toasts).toContainEqual({
    body: "Couldn't check for updates. Check your connection and try again.",
    uniqueID: 'app:update',
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();

  await act(async () => emitUpdateEvent?.(makeSnapshot({ phase: 'available', available, totalBytes: 50_000_000 })));
  await act(async () => buttonByText('Update and restart')?.click());
  await act(async () => {
    emitUpdateEvent?.(makeSnapshot({
      phase: 'available',
      available,
      totalBytes: 50_000_000,
      failure: { message: 'Signature verification failed. Try again.', retryable: true },
    }));
  });

  expect(toasts).toContainEqual({ body: 'Signature verification failed. Try again.', uniqueID: 'app:update' });
  expect(buttonByText('Update and restart')?.disabled).toBe(false);
  offToast();
});
