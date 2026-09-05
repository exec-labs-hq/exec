/**
 * Which repositories may help improve Exec, one row per repository.
 *
 * Sharing is a consequential, per-repository decision, so every change still
 * goes through an explicit confirmation dialog. The redesign only changes how
 * this reads: the shared settings row vocabulary instead of a bespoke page.
 */
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useEffect, useMemo, useState } from 'react';

import { LockGlyph } from '../shared/icons.js';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from './settings/SettingsPrimitives.js';
import type { Repository } from './workspace-model.js';
import {
  disableRepositorySharing,
  enableRepositorySharing,
  getRepositorySharingStatuses,
  getStorageUsage,
  loadWorkspace,
  reclaimStorage,
  type RepositorySharingStatus,
} from '../shared/ipc.js';

function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unit: (typeof units)[number] = units[0];
  for (const next of units.slice(1)) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

type PendingChange = {
  repository: Repository;
  mode: 'enable' | 'disable';
};

function sharingLabel(status: RepositorySharingStatus | undefined): string {
  return status?.mode === 'share_for_improvement' ? 'Sharing enabled' : 'Local only';
}

function sharingDescription(status: RepositorySharingStatus | undefined): string {
  return status?.mode === 'share_for_improvement'
    ? 'Future eligible interactions may be collected.'
    : 'Conversations and artifacts stay on this device.';
}

export function PrivacyDataSettingsPage(): React.JSX.Element {
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [statuses, setStatuses] = useState<RepositorySharingStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);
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
    try {
      const storage = await reclaimStorage();
      setStorageBytes(storage.totalBytes);
      setError(null);
    } catch {
      setError('Could not reclaim local storage. Try again.');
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
        setStatuses((current) => [
          ...current.filter((item) => item.repositoryId !== status.repositoryId),
          status,
        ]);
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

  return (
    <>
      <SettingsHeader
        id="privacy-data-heading"
        title="Privacy & Data"
        description="Decide which repositories may help improve future versions of Exec."
        icon={LockGlyph}
        actions={(
          <SettingsButton
            label="Refresh"
            busy={loading}
            busyLabel="Refreshing"
            onClick={() => void refresh()}
          />
        )}
      />

      {error && <SettingsError message={error} />}

      <SettingsGroup title="Local storage" labelledBy="local-storage-heading">
        <SettingsRow
          title="Exec data"
          description="Conversation output and recovery data stored privately on this device."
          control={(
            <>
              <SettingsStatus
                label={storageBytes === null ? 'Calculating' : formatStorageBytes(storageBytes)}
                tone="neutral"
              />
              <SettingsButton
                label="Reclaim"
                busy={reclaiming}
                busyLabel="Reclaiming"
                onClick={() => void reclaim()}
              />
            </>
          )}
        />
      </SettingsGroup>

      <SettingsGroup title="Improve Exec" labelledBy="improve-exec-heading">
        <SettingsRow
          title="New repositories start local only"
          description="When you enable sharing for a repository, eligible future task messages and coding-agent responses may be collected to improve Exec. Existing conversations stay local."
        />
      </SettingsGroup>

      <SettingsGroup
        title="Repositories"
        labelledBy="repositories-heading"
        note={loading ? 'Sharing applies only to future activity.' : `${repositories.length} total, future activity only`}
      >
        {loading ? (
          <div className="border-b border-border py-4">
            <LoadingIndicator label="Loading repositories" className="type-hint normal-case tracking-normal text-muted-foreground" />
          </div>
        ) : repositories.length === 0 ? (
          <SettingsEmpty
            title="No repositories yet."
            description="Add a repository to choose its sharing preference."
          />
        ) : repositories.map((repository) => {
          const status = statusByRepository.get(repository.id);
          const enabled = status?.mode === 'share_for_improvement';
          return (
            <SettingsRow
              key={repository.id}
              title={repository.name}
              description={sharingDescription(status)}
              control={(
                <>
                  <SettingsStatus label={sharingLabel(status)} tone={enabled ? 'success' : 'neutral'} />
                  <SettingsButton
                    label={enabled ? 'Manage' : 'Enable'}
                    onClick={() => setPending({ repository, mode: enabled ? 'disable' : 'enable' })}
                  />
                </>
              )}
            />
          );
        })}
      </SettingsGroup>

      <AlertDialog
        isOpen={pending !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setPending(null);
        }}
        title={pending?.mode === 'enable' ? `Help improve Exec with ${pending.repository.name}?` : `Stop sharing ${pending?.repository.name}?`}
        description={pending?.mode === 'enable'
          ? 'Future eligible task messages and coding-agent responses from this repository may be collected. Existing conversations remain local. Recognized secrets and excluded content stay on this device where possible.'
          : 'New activity from this repository will remain local immediately. Existing local conversations stay available.'}
        actionLabel={pending?.mode === 'enable' ? 'Enable sharing' : 'Stop sharing'}
        cancelLabel="Cancel"
        actionVariant={pending?.mode === 'disable' ? 'destructive' : 'primary'}
        isActionLoading={saving}
        onAction={() => void applyPendingChange()}
        width={460}
      />
    </>
  );
}
