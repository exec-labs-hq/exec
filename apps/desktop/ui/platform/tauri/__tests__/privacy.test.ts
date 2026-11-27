import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves the repository-sharing fallback values', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const api = await import('../privacy.js');

  await expect(api.getRepositorySharingStatuses()).resolves.toEqual([]);
  await expect(api.enableRepositorySharing('repository_1')).resolves.toEqual({
    repositoryId: 'repository_1',
    mode: 'share_for_improvement',
    policyId: 'preview',
    effectiveAt: 1_700_000_000_000,
  });
  await expect(api.disableRepositorySharing('repository_1')).resolves.toBe(true);
  await expect(api.getStorageUsage()).resolves.toEqual({ totalBytes: 0 });
  await expect(api.reclaimStorage()).resolves.toEqual({ totalBytes: 0 });
  await expect(api.getBackupPreferences()).resolves.toEqual({ enabled: false, interval_days: 30 });
  await expect(api.updateBackupPreferences({ enabled: true })).resolves.toEqual({ enabled: true, interval_days: 30 });
  await expect(api.updateBackupPreferences({ interval_days: 90 })).resolves.toEqual({ enabled: true, interval_days: 90 });
  await expect(api.updateBackupPreferences({ enabled: false })).resolves.toEqual({ enabled: false, interval_days: 90 });
  await expect(api.getBackupPreferences()).resolves.toEqual({ enabled: false, interval_days: 90 });
  await expect(api.getUsageDataStatus()).resolves.toEqual({ enabled: false, lockedByEnvironment: false });
  await expect(api.setUsageDataEnabled(true)).resolves.toEqual({ enabled: true, lockedByEnvironment: false });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native repository-sharing commands preserve finite call and snake_case contracts', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const api = await import('../privacy.js');

  await api.getRepositorySharingStatuses();
  await api.enableRepositorySharing('repository_1');
  await api.disableRepositorySharing('repository_1');
  await api.getStorageUsage();
  await api.reclaimStorage();
  await api.getBackupPreferences();
  await api.updateBackupPreferences({ enabled: true });
  await api.updateBackupPreferences({ interval_days: 360 });
  await api.updateBackupPreferences({ enabled: false });

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['collection_repository_sharing_statuses'],
    ['collection_enable_repository_sharing', { repository_id: 'repository_1' }],
    ['collection_disable_repository_sharing', { repository_id: 'repository_1' }],
    ['storage_usage'],
    ['storage_reclaim'],
    ['storage_backup_preferences'],
    ['storage_set_backup_preferences', { enabled: true }],
    ['storage_set_backup_preferences', { interval_days: 360 }],
    ['storage_set_backup_preferences', { enabled: false }],
  ]);
});

test('reading backup settings after reopening waits for the pending save', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const preferences = { enabled: true, interval_days: 90 };
  const pending = Promise.withResolvers<typeof preferences>();
  mocks.invokeFinite.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preferences);
  const api = await import('../privacy.js');

  const save = api.updateBackupPreferences({ interval_days: 90 });
  const reopen = api.getBackupPreferences();
  expect(mocks.invokeFinite).toHaveBeenCalledTimes(1);
  pending.resolve(preferences);

  await expect(save).resolves.toEqual(preferences);
  await expect(reopen).resolves.toEqual(preferences);
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('storage_backup_preferences');
});

test('reading usage data status after reopening waits for the pending save', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const updated = { enabled: false, lockedByEnvironment: false };
  const pending = Promise.withResolvers<typeof updated>();
  mocks.invokeFinite.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(updated);
  // Dynamic import re-evaluates module-scoped `isBrowserPreview` after setting `__TAURI_INTERNALS__`.
  const api = await import('../privacy.js');

  const save = api.setUsageDataEnabled(false);
  const reopen = api.getUsageDataStatus();
  expect(mocks.invokeFinite).toHaveBeenCalledTimes(1);
  pending.resolve(updated);

  await expect(save).resolves.toEqual(updated);
  await expect(reopen).resolves.toEqual(updated);
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('metrics_enabled');
});
