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
  await expect(api.getAutomaticBackups()).resolves.toBe(false);
  await expect(api.setAutomaticBackups(true)).resolves.toBe(true);
  await expect(api.getAutomaticBackups()).resolves.toBe(true);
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
  await api.getAutomaticBackups();
  await api.setAutomaticBackups(true);
  await api.setAutomaticBackups(false);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['collection_repository_sharing_statuses'],
    ['collection_enable_repository_sharing', { repository_id: 'repository_1' }],
    ['collection_disable_repository_sharing', { repository_id: 'repository_1' }],
    ['storage_usage'],
    ['storage_reclaim'],
    ['storage_backup_enabled'],
    ['storage_set_backup_enabled', { enabled: true }],
    ['storage_set_backup_enabled', { enabled: false }],
  ]);
});
