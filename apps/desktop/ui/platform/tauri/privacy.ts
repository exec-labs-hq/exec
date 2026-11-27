import type { RepositorySharingStatus } from '../../entities/workspace/model/sharing.js';
import { BACKUP_INTERVAL_OPTIONS, type BackupPreferences, type StorageUsage } from '../../entities/workspace/model/storage.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** Read repository-scoped collection states. No status implies no sharing. */
export const getRepositorySharingStatuses = (): Promise<RepositorySharingStatus[]> =>
  isBrowserPreview
    ? Promise.resolve([])
    : invokeFinite<RepositorySharingStatus[]>('collection_repository_sharing_statuses');

/** Explicitly opt one repository into future eligible collection. */
export const enableRepositorySharing = (repositoryId: string): Promise<RepositorySharingStatus> =>
  isBrowserPreview
    ? Promise.resolve({ repositoryId, mode: 'share_for_improvement', policyId: 'preview', effectiveAt: Date.now() })
    : invokeFinite<RepositorySharingStatus>('collection_enable_repository_sharing', { repository_id: repositoryId });

/** Stop new records from entering the repository's collection outbox. */
export const disableRepositorySharing = (repositoryId: string): Promise<boolean> =>
  isBrowserPreview
    ? Promise.resolve(true)
    : invokeFinite<boolean>('collection_disable_repository_sharing', { repository_id: repositoryId });

export const getStorageUsage = (): Promise<StorageUsage> =>
  isBrowserPreview ? Promise.resolve({ totalBytes: 0 }) : invokeFinite('storage_usage');

export const reclaimStorage = (): Promise<StorageUsage> =>
  isBrowserPreview ? Promise.resolve({ totalBytes: 0 }) : invokeFinite('storage_reclaim');

let previewBackupPreferences: BackupPreferences = { enabled: false, interval_days: BACKUP_INTERVAL_OPTIONS[0] };
let pendingBackupUpdate: Promise<BackupPreferences> | undefined;

export async function getBackupPreferences(): Promise<BackupPreferences> {
  if (isBrowserPreview) return previewBackupPreferences;
  // Settings can be reopened while the previous mount is still saving.
  await pendingBackupUpdate?.catch(() => undefined);
  return invokeFinite('storage_backup_preferences');
}

export async function updateBackupPreferences(patch: Partial<BackupPreferences>): Promise<BackupPreferences> {
  if (isBrowserPreview) {
    previewBackupPreferences = { ...previewBackupPreferences, ...patch };
    return previewBackupPreferences;
  }
  const request = invokeFinite<BackupPreferences>('storage_set_backup_preferences', patch);
  pendingBackupUpdate = request;
  try {
    return await request;
  } finally {
    if (pendingBackupUpdate === request) pendingBackupUpdate = undefined;
  }
}

export interface UsageDataStatus {
  enabled: boolean;
  lockedByEnvironment: boolean;
}

let pendingUsageDataUpdate: Promise<UsageDataStatus> | undefined;

/** Whether anonymous usage data is being shared right now, and whether the environment locks it off. */
export async function getUsageDataStatus(): Promise<UsageDataStatus> {
  if (isBrowserPreview) return { enabled: false, lockedByEnvironment: false };
  await pendingUsageDataUpdate?.catch(() => undefined);
  return invokeFinite<UsageDataStatus>('metrics_enabled');
}

/** Turn usage data sharing on or off. Resolves to the resulting status. */
export async function setUsageDataEnabled(enabled: boolean): Promise<UsageDataStatus> {
  if (isBrowserPreview) return { enabled, lockedByEnvironment: false };
  const request = invokeFinite<UsageDataStatus>('set_metrics_enabled', { enabled });
  pendingUsageDataUpdate = request;
  try {
    return await request;
  } finally {
    if (pendingUsageDataUpdate === request) pendingUsageDataUpdate = undefined;
  }
}
