import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useState } from 'react';

import { LockGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsHeader, SettingsRow, SettingsStatus } from '../primitives/public.js';
import { formatStorageBytes, sharingDescription, sharingLabel } from '../model/privacy-data.js';
import { AutomaticBackupsRow } from './AutomaticBackupsRow.js';
import { ReportProblemRow } from './ReportProblemRow.js';
import { UsageDataRow } from './UsageDataRow.js';
import { WorktreeCleanupRow } from './WorktreeCleanupRow.js';
import { usePrivacyDataSettings } from './usePrivacyDataSettings.js';

/** Settings screen for local retention and explicit repository sharing choices. */
export function PrivacyDataSettingsPage(): React.JSX.Element {
  const state = usePrivacyDataSettings();
  const [confirmReclaim, setConfirmReclaim] = useState(false);
  return (
    <>
      <SettingsHeader
        id="privacy-data-heading"
        title="Privacy & Data"
        description="Decide which Projects may help improve future versions of Exec."
        icon={LockGlyph}
        actions={<SettingsButton label="Refresh" busy={state.loading} busyLabel="Refreshing" onClick={() => void state.refresh()} />}
      />
      {state.error && <SettingsError message={state.error} />}
      <SettingsGroup title="Local storage" labelledBy="local-storage-heading">
        <SettingsRow
          title="Exec data"
          description="Conversation output and recovery data stored privately on this device."
          control={<><SettingsStatus label={state.storageBytes === null ? 'Calculating' : formatStorageBytes(state.storageBytes)} tone="neutral" /><SettingsButton label="Reclaim" busy={state.reclaiming} busyLabel="Reclaiming" onClick={() => setConfirmReclaim(true)} /></>}
        />
        <AutomaticBackupsRow />
        <WorktreeCleanupRow />
      </SettingsGroup>
      <SettingsGroup title="Improve Exec" labelledBy="improve-exec-heading">
        <UsageDataRow />
        <SettingsRow title="New Projects start local only" description="When you enable sharing for a repository, eligible future task messages and coding-agent responses may be collected to improve Exec. Existing conversations stay local." />
      </SettingsGroup>
      <SettingsGroup title="Projects" labelledBy="repositories-heading" note={state.loading ? 'Sharing applies only to future activity.' : `${state.repositories.length} total, future activity only`}>
        {state.loading ? <SettingsRowSkeleton count={2} hasAvatar={false} /> : state.repositories.length === 0 ? (
          <SettingsEmpty title="No Projects yet." description="Add a repository to choose its sharing preference." />
        ) : state.repositories.map((repository) => {
          const status = state.statusByRepository.get(repository.id);
          const enabled = status?.mode === 'share_for_improvement';
          return (
            <SettingsRow
              key={repository.id}
              title={repository.name}
              description={sharingDescription(status)}
              control={<><SettingsStatus label={sharingLabel(status)} tone={enabled ? 'success' : 'neutral'} /><SettingsButton label={enabled ? 'Manage' : 'Enable'} onClick={() => state.setPending({ repository, mode: enabled ? 'disable' : 'enable' })} /></>}
            />
          );
        })}
      </SettingsGroup>
      <SettingsGroup title="Troubleshooting" labelledBy="troubleshooting-heading">
        <ReportProblemRow />
      </SettingsGroup>
      <AlertDialog
        isOpen={confirmReclaim}
        onOpenChange={setConfirmReclaim}
        title="Remove older backups?"
        description="This removes old automatic backups from this device. Exec keeps your current backup if you have one."
        actionLabel="Remove older backups"
        cancelLabel="Cancel"
        actionVariant="destructive"
        onAction={() => { setConfirmReclaim(false); void state.reclaim(); }}
        width={460}
      />
      <AlertDialog
        isOpen={state.pending !== null}
        onOpenChange={(open) => { if (!open && !state.saving) state.setPending(null); }}
        title={state.pending?.mode === 'enable' ? `Help improve Exec with ${state.pending.repository.name}?` : `Stop sharing ${state.pending?.repository.name}?`}
        description={state.pending?.mode === 'enable'
          ? 'Future eligible task messages and coding-agent responses from this repository may be collected. Existing conversations remain local. Recognized secrets and excluded content stay on this device where possible.'
          : 'New activity from this repository will remain local immediately. Existing local conversations stay available.'}
        actionLabel={state.pending?.mode === 'enable' ? 'Enable sharing' : 'Stop sharing'}
        cancelLabel="Cancel"
        actionVariant={state.pending?.mode === 'disable' ? 'destructive' : 'primary'}
        isActionLoading={state.saving}
        onAction={() => void state.applyPendingChange()}
        width={460}
      />
    </>
  );
}
