import type {
  AppUpdatePhase,
  AppUpdateSnapshot,
  InstallBlockReason,
} from '../../../../platform/tauri/updater.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';
import { useAppUpdater } from '../runtime/useAppUpdater.js';

function renderGroupStatus(phase: AppUpdatePhase): React.JSX.Element | null {
  if (phase === 'available') return <SettingsStatus tone="attention" label="Updates available" />;
  if (phase === 'up_to_date') return <SettingsStatus tone="success" label="Up to date" />;
  if (phase === 'idle' || phase === 'unconfigured') return <SettingsStatus tone="neutral" label="Current" />;
  return null;
}

function formatBlockedReason(reason: InstallBlockReason | null): string {
  switch (reason) {
    case 'mounted_dmg':
      return 'Move Exec to Applications before installing this update.';
    case 'translocated':
      return 'Move Exec to Applications and reopen it to install updates.';
    case 'read_only_location':
      return 'Exec does not have permission to replace this app bundle.';
    case 'not_app_bundle':
    default:
      return 'In-place updates are only available in a packaged Exec app.';
  }
}

function formatProgressDescription(snapshot: AppUpdateSnapshot): string {
  if (snapshot.phase === 'downloading') {
    const totalBytes = snapshot.totalBytes ?? snapshot.available?.totalBytes ?? null;
    if (totalBytes !== null && totalBytes > 0) {
      const pct = Math.min(100, Math.max(0, Math.round((snapshot.downloadedBytes / totalBytes) * 100)));
      return `Downloading update - ${pct}%`;
    }
    return 'Downloading update.';
  }
  if (snapshot.phase === 'verifying') return 'Verifying signature and app bundle.';
  if (snapshot.phase === 'installing') return 'Backing up workspace data and installing update.';
  if (snapshot.phase === 'restarting') return 'Restarting Exec.';
  return '';
}

/** General Settings section for checking and installing signed Exec app updates. */
export function AppUpdatesSettingsGroup(): React.JSX.Element {
  const { snapshot, checking, installing, cancelling, onCheck, onInstall, onCancel } = useAppUpdater();
  const currentTitle = snapshot.currentVersion ? `Exec ${snapshot.currentVersion}` : 'Exec';
  const groupAction = renderGroupStatus(snapshot.phase);

  if (snapshot.phase === 'unconfigured') {
    return (
      <SettingsGroup title="Software update" labelledBy="general-updates-heading" action={groupAction}>
        <SettingsRow
          title={<span className="tabular-nums">{currentTitle}</span>}
          description="Automatic updates are not configured for this build."
        />
      </SettingsGroup>
    );
  }

  if (
    snapshot.phase === 'downloading'
    || snapshot.phase === 'verifying'
    || snapshot.phase === 'installing'
    || snapshot.phase === 'restarting'
  ) {
    const targetTitle = `Updating to Exec ${snapshot.available?.version ?? ''}`.trim();
    const busyLabel = snapshot.phase === 'downloading'
      ? 'Downloading...'
      : snapshot.phase === 'verifying'
        ? 'Verifying...'
        : snapshot.phase === 'installing'
          ? 'Installing...'
          : 'Restarting...';

    return (
      <SettingsGroup title="Software update" labelledBy="general-updates-heading" action={groupAction}>
        <SettingsRow
          title={<span className="tabular-nums">{targetTitle}</span>}
          description={<span className="tabular-nums">{formatProgressDescription(snapshot)}</span>}
          control={snapshot.phase === 'downloading' ? (
            <div className="flex items-center gap-1.5">
              <SettingsButton
                variant="secondary"
                label="Cancel"
                busy={cancelling}
                busyLabel="Cancelling..."
                onClick={onCancel}
              />
              <SettingsButton variant="primary" label="Update and restart" busy busyLabel={busyLabel} onClick={onInstall} />
            </div>
          ) : (
            <SettingsButton variant="primary" label="Update and restart" busy busyLabel={busyLabel} onClick={onInstall} />
          )}
        />
      </SettingsGroup>
    );
  }

  if (snapshot.phase === 'available' && snapshot.available !== null) {
    const notes = snapshot.available.notes?.trim();
    const fallbackNotes = snapshot.currentVersion
      ? `Installed version is ${snapshot.currentVersion}. Exec will install the update and reopen.`
      : 'Exec will install the update and reopen.';
    const description = snapshot.canInstallInPlace
      ? (notes || fallbackNotes)
      : formatBlockedReason(snapshot.installBlockReason);

    return (
      <SettingsGroup title="Software update" labelledBy="general-updates-heading" action={groupAction}>
        <SettingsRow
          title={<span className="tabular-nums">{`Exec ${snapshot.available.version} is available`}</span>}
          description={<span className="tabular-nums">{description}</span>}
          control={snapshot.canInstallInPlace ? (
            <div className="flex items-center gap-1.5">
              <SettingsButton
                variant="secondary"
                label="Check again"
                busy={checking}
                busyLabel="Checking..."
                disabled={installing}
                onClick={onCheck}
              />
              <SettingsButton
                variant="primary"
                label="Update and restart"
                busy={installing}
                busyLabel="Starting..."
                onClick={onInstall}
              />
            </div>
          ) : (
            <SettingsButton variant="secondary" label="Check again" busy={checking} busyLabel="Checking..." onClick={onCheck} />
          )}
        />
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup title="Software update" labelledBy="general-updates-heading" action={groupAction}>
      <SettingsRow
        title={<span className="tabular-nums">{currentTitle}</span>}
        description={
          snapshot.phase === 'up_to_date'
            ? 'Exec is up to date.'
            : 'Check for new releases and install updates in place.'
        }
        control={(
          <SettingsButton
            variant="secondary"
            label="Check for updates"
            busy={checking}
            busyLabel="Checking..."
            onClick={onCheck}
          />
        )}
      />
    </SettingsGroup>
  );
}
