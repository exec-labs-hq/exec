import type { RepositorySharingStatus } from '../../entities/workspace/model/sharing.js';
import type { StorageUsage } from '../../entities/workspace/model/storage.js';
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

let previewAutomaticBackups = false;

export const getAutomaticBackups = (): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(previewAutomaticBackups) : invokeFinite('storage_backup_enabled');

export const setAutomaticBackups = (enabled: boolean): Promise<boolean> => {
  if (isBrowserPreview) {
    previewAutomaticBackups = enabled;
    return Promise.resolve(enabled);
  }
  return invokeFinite('storage_set_backup_enabled', { enabled });
};
