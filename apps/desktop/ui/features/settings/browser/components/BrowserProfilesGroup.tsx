import { useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';

import { ProfileAvatar } from '../../../../components/ProfileAvatar.js';
import type { BrowserProfile } from '../../../../platform/tauri/browser-profiles.js';
import { useBrowserProfiles } from '../../../workspace/browser/public.js';
import { SettingsButton, SettingsError, SettingsGroup, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { formatWhen, importSummary } from '../model/format.js';

interface BrowserProfilesGroupProps {
  /** Opens the import from Chrome dialog. */
  onImport: () => void;
  /** What the last import brought in, shown by its button. */
  importStatus: string | null;
}

/** "ada@example.com - Synced today 14:05", or why it is not synced. */
function describe(profile: BrowserProfile): string {
  const sync = !profile.chromeFolder
    ? 'Not linked to Chrome'
    : profile.syncedMs === null
      ? 'Not synced'
      : `Synced ${formatWhen(profile.syncedMs).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase())}`;
  return profile.email ? `${profile.email} - ${sync}` : sync;
}

/**
 * The browser's profiles, each with its own sign-ins, history, and saved
 * passwords: which one is in use, syncing with Chrome, and removing.
 */
export function BrowserProfilesGroup({ onImport, importStatus }: BrowserProfilesGroupProps): React.JSX.Element {
  const controller = useBrowserProfiles();
  const { profiles, pending, lastSync } = controller;
  const [removing, setRemoving] = useState<BrowserProfile | null>(null);
  const busy = pending !== null;
  const isPending = (action: string, id: string | null): boolean => pending?.action === action && pending.id === id;

  return (
    <>
      <SettingsGroup title="Profiles" note="Open tabs switch when you reload them" labelledBy="browser-profiles-heading">
        {profiles?.profiles.map((profile) => {
          const inUse = profile.id === profiles.activeId;
          return (
            <SettingsRow
              key={profile.id}
              title={profile.name}
              description={describe(profile)}
              leading={<ProfileAvatar url={profile.picture} name={profile.name} />}
              control={<>
                {lastSync?.id === profile.id && !busy && (
                  <SettingsStatus label={importSummary(lastSync.result)} tone="success" />
                )}
                {inUse && <SettingsStatus label="In use" tone="success" />}
                {profile.chromeFolder && (
                  <SettingsButton
                    label="Sync"
                    busy={isPending('sync', profile.id)}
                    busyLabel="Syncing"
                    disabled={busy}
                    onClick={() => void controller.sync(profile.id)}
                  />
                )}
                {!inUse && (
                  <>
                    <SettingsButton
                      label="Use"
                      busy={isPending('switch', profile.id)}
                      busyLabel="Switching"
                      disabled={busy}
                      onClick={() => void controller.switchTo(profile.id)}
                    />
                    <SettingsButton label="Remove" variant="danger" disabled={busy} onClick={() => setRemoving(profile)} />
                  </>
                )}
              </>}
            />
          );
        })}
        <SettingsRow
          title="Import from Chrome"
          description="Copy a Chrome profile's sign-ins, saved passwords, and history. Importing one that is already here syncs it. You don't need to close Chrome."
          control={<>
            {importStatus !== null && <SettingsStatus label={importStatus} tone="success" />}
            <SettingsButton label="Import" disabled={busy} onClick={onImport} />
          </>}
        />
        {controller.error && <SettingsError message={controller.error} />}
      </SettingsGroup>

      <AlertDialog
        isOpen={removing !== null}
        onOpenChange={(open) => { if (!open && !isPending('delete', removing?.id ?? null)) setRemoving(null); }}
        title={`Remove ${removing?.name ?? 'this profile'}?`}
        description="Its sign-ins, history, and saved passwords are removed from Exec. Nothing changes in Chrome."
        actionLabel="Remove profile"
        cancelLabel="Cancel"
        actionVariant="destructive"
        isActionLoading={removing !== null && isPending('delete', removing.id)}
        onAction={() => {
          if (!removing) return;
          void controller.remove(removing.id).then(() => setRemoving(null));
        }}
        width={440}
      />
    </>
  );
}
