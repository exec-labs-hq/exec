import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useEffect, useMemo, useState } from 'react';

import type { Repository } from './workspace-model.js';
import {
  disableRepositorySharing,
  enableRepositorySharing,
  getRepositorySharingStatuses,
  loadWorkspace,
  type RepositorySharingStatus,
} from '../shared/ipc.js';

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

  const refresh = async (): Promise<void> => {
    setLoading(true);
    try {
      const [workspace, nextStatuses] = await Promise.all([
        loadWorkspace(),
        getRepositorySharingStatuses(),
      ]);
      setRepositories(workspace.repositories);
      setStatuses(nextStatuses);
      setError(null);
    } catch {
      setError('Could not load data-sharing preferences. Try again.');
    } finally {
      setLoading(false);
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
    <section className="mx-auto w-full max-w-[980px] px-6 py-6" aria-labelledby="privacy-data-heading">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h1 id="privacy-data-heading" className="type-display text-foreground">Privacy &amp; Data</h1>
          <p className="mt-1 max-w-[620px] type-caption text-muted-foreground">
            Decide which repositories may help improve future versions of Exec.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-sm border border-border px-3 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
        >
          {loading ? 'Refreshing' : 'Refresh'}
        </button>
      </div>

      <section className="mt-7 border-y border-border py-5" aria-labelledby="improve-exec-heading">
        <h2 id="improve-exec-heading" className="type-button text-foreground">Improve Exec</h2>
        <p className="mt-1 max-w-[680px] type-caption text-muted-foreground">
          When you enable sharing for a repository, eligible future task messages and coding-agent responses may be collected to improve Exec.
          Existing conversations stay local.
        </p>
        <div className="mt-4 flex items-center gap-3 rounded-sm bg-muted px-3 py-2.5">
          <span className="type-button text-foreground">New repositories start local only</span>
          <span className="ml-auto type-caption text-muted-foreground">No sharing until you enable it per repository.</span>
        </div>
      </section>

      <section className="mt-8" aria-labelledby="repositories-heading">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h2 id="repositories-heading" className="type-button text-foreground">Repositories</h2>
            <p className="mt-1 type-caption text-muted-foreground">Sharing applies only to future eligible activity in each repository.</p>
          </div>
          {!loading && <span className="type-caption text-muted-foreground">{repositories.length} total</span>}
        </div>

        {error && <p className="mt-4 type-caption text-danger" role="alert">{error}</p>}

        {loading ? (
          <div className="mt-5 border-y border-border py-5" aria-live="polite">
            <p className="type-caption text-muted-foreground">Loading repositories…</p>
          </div>
        ) : repositories.length === 0 ? (
          <div className="mt-5 border-y border-border py-5">
            <p className="type-button text-foreground">No repositories yet.</p>
            <p className="mt-1 type-caption text-muted-foreground">Add a repository to choose its sharing preference.</p>
          </div>
        ) : (
          <div className="mt-5 divide-y divide-border border-y border-border">
            {repositories.map((repository) => {
              const status = statusByRepository.get(repository.id);
              const enabled = status?.mode === 'share_for_improvement';
              return (
                <div key={repository.id} className="flex items-center gap-4 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate type-button text-foreground">{repository.name}</p>
                    <p className="mt-1 type-caption text-muted-foreground">{sharingDescription(status)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className={enabled ? 'rounded-pill bg-success/10 px-2 py-1 type-hint normal-case tracking-normal text-success' : 'rounded-pill bg-muted px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground'}>
                      {sharingLabel(status)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPending({ repository, mode: enabled ? 'disable' : 'enable' })}
                      className="rounded-sm border border-border px-3 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                    >
                      {enabled ? 'Manage' : 'Enable'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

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
    </section>
  );
}
