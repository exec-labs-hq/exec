import { useEffect, useMemo, useState } from 'react';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type { RepositorySharingStatus } from '../../../entities/workspace/model/sharing.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import {
  disableRepositorySharing,
  enableRepositorySharing,
  getRepositorySharingStatuses,
  getStorageUsage,
  reclaimStorage,
} from '../../../platform/tauri/privacy.js';
import { loadWorkspace } from '../../../platform/tauri/projects/workspace.js';
import type { PendingRepositorySharingChange } from '../model/privacy-data.js';

/** Owns local storage and per-repository data-sharing reads and mutations. */
export function usePrivacyDataSettings() {
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [statuses, setStatuses] = useState<RepositorySharingStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingRepositorySharingChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [storageBytes, setStorageBytes] = useState<number | null>(null);
  const [reclaiming, setReclaiming] = useState(false);

  const refresh = async (): Promise<void> => {
    setLoading(true);
    try {
      const [workspace, nextStatuses, storage] = await Promise.all([
        loadWorkspace(),
        getRepositorySharingStatuses(),
        getStorageUsage(),
      ]);
      setRepositories(workspace.repositories);
      setStatuses(nextStatuses);
      setStorageBytes(storage.totalBytes);
      setError(null);
    } catch {
      setError('Could not load data-sharing preferences. Try again.');
    } finally {
      setLoading(false);
    }
  };
  const reclaim = async (): Promise<void> => {
    setReclaiming(true);
    setError(null);
    try {
      const storage = await reclaimStorage();
      setStorageBytes(storage.totalBytes);
    } catch (reason) {
      setError(isServiceError(reason) && reason.code === 'storage_unavailable'
        ? 'Older backups were removed. Refresh Settings to update the storage total.'
        : 'Could not remove older backups. Try again.');
    } finally {
      setReclaiming(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const statusByRepository = useMemo(
    () => new Map(statuses.map((status) => [status.repositoryId, status])),
    [statuses],
  );
  const applyPendingChange = async (): Promise<void> => {
    if (!pending) return;
    setSaving(true);
    try {
      if (pending.mode === 'enable') {
        const status = await enableRepositorySharing(pending.repository.id);
        setStatuses((current) => [...current.filter((item) => item.repositoryId !== status.repositoryId), status]);
      } else {
        await disableRepositorySharing(pending.repository.id);
        setStatuses((current) => current.map((status) => (
          status.repositoryId === pending.repository.id
            ? { ...status, mode: 'local_only', policyId: null, effectiveAt: null }
            : status
        )));
      }
      setPending(null);
      setError(null);
    } catch {
      setError('Could not update data sharing for this repository. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return {
    applyPendingChange,
    error,
    loading,
    pending,
    reclaim,
    reclaiming,
    refresh,
    repositories,
    saving,
    setPending,
    statusByRepository,
    storageBytes,
  };
}
