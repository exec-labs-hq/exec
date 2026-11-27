import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorktreeCleanupDays } from '../../../platform/tauri/worktree-cleanup.js';
import { PrivacyDataSettingsPage } from '../components/PrivacyDataSettingsPage.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), showErrorToast: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));
vi.mock('../../../components/toast.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../components/toast.js')>(),
  showErrorToast: mocks.showErrorToast,
}));
vi.mock('../components/AutomaticBackupsRow.js', () => ({ AutomaticBackupsRow: () => <div>Automatic backups</div> }));
vi.mock('../components/UsageDataRow.js', () => ({ UsageDataRow: () => <div>Usage data</div> }));
vi.mock('../components/usePrivacyDataSettings.js', () => ({
  usePrivacyDataSettings: () => ({ loading: false, storageBytes: 0, pending: null, repositories: [] }),
}));

let host: HTMLDivElement;
let root: Root;

function cleanupSelect(): HTMLSelectElement {
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Worktree cleanup"]');
  if (!select) throw new Error('Worktree cleanup select is missing.');
  return select;
}

async function change(value: string): Promise<void> {
  const select = cleanupSelect();
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function render(): Promise<void> {
  await act(async () => root.render(<PrivacyDataSettingsPage />));
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('offers Off and each supported interval in Local storage', async () => {
  mocks.invokeFinite.mockResolvedValueOnce(null);
  await render();

  const select = cleanupSelect();
  const group = select.closest('section');
  expect(group?.getAttribute('aria-labelledby')).toBe('local-storage-heading');
  expect(group?.textContent).toContain('Automatic backups');
  expect([...select.options].map((option) => option.text)).toEqual([
    'Off', 'After 15 days', 'After 30 days', 'After 60 days', 'After 90 days',
  ]);
  expect(select.value).toBe('off');
  expect(mocks.invokeFinite.mock.calls).toEqual([['storage_worktree_cleanup']]);
});

test('keeps the current choice while saving and loads the confirmed Off value', async () => {
  const pending = Promise.withResolvers<WorktreeCleanupDays>();
  mocks.invokeFinite.mockResolvedValueOnce(30).mockReturnValueOnce(pending.promise);
  await render();
  await change('off');

  expect(cleanupSelect().value).toBe('30');
  expect(cleanupSelect().disabled).toBe(true);
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('storage_set_worktree_cleanup', { days: null });

  await act(async () => pending.resolve(null));
  expect(cleanupSelect().value).toBe('off');
  expect(cleanupSelect().disabled).toBe(false);
});

test('reads the native preference again if saving fails', async () => {
  mocks.invokeFinite.mockResolvedValueOnce(15).mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce(15);
  await render();
  await change('90');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['storage_worktree_cleanup'], ['storage_set_worktree_cleanup', { days: 90 }], ['storage_worktree_cleanup'],
  ]);
  expect(mocks.showErrorToast).toHaveBeenCalledWith(expect.stringContaining('Could not confirm'), expect.any(String));
  expect(host.textContent).not.toContain('private detail');
  expect(cleanupSelect().value).toBe('15');
});

test('reopening Settings waits for the outstanding save before reading the preference', async () => {
  const pending = Promise.withResolvers<WorktreeCleanupDays>();
  mocks.invokeFinite.mockResolvedValueOnce(15).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(60);
  await render();
  await change('60');
  await act(async () => root.render(null));
  await render();

  expect(mocks.invokeFinite).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading');

  await act(async () => pending.resolve(60));
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('storage_worktree_cleanup');
  expect(cleanupSelect().value).toBe('60');
});
