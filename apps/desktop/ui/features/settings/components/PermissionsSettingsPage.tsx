/**
 * macOS permission facts, as rows the user can act on.
 *
 * The System access rows pull an authoritative native snapshot on mount and
 * subscribe only for later changes. They are deliberately independent of Voice
 * Input and focused-app tracking.
 */
import { useCallback, useEffect, useState } from 'react';

import {
  permissionStatus,
  requestPermissionSetup,
  type PermissionKind,
} from '../../../platform/tauri/permissions.js';
import { CheckGlyph, OpenRefGlyph, ShieldGlyph } from '../../../components/icons/index.js';
import type { PermissionSnapshot, PermissionState } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/use-core-event.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
  type SettingsStatusTone,
} from '../primitives/public.js';

type Grant = {
  id: PermissionKind;
  state: 'accessibility' | 'screenRecording' | 'microphone';
  title: string;
  description: string;
};

const GRANTS: ReadonlyArray<Grant> = [
  {
    id: 'microphone',
    state: 'microphone',
    title: 'Microphone',
    description: 'Needed before Exec can hear a spoken task.',
  },
  {
    id: 'accessibility',
    state: 'accessibility',
    title: 'Accessibility',
    description: 'Needed for the global hotkey, window awareness, and to operate an approved app.',
  },
  {
    id: 'screen_recording',
    state: 'screenRecording',
    title: 'Screen Recording',
    description: 'Needed when a task asks about what is on screen, and to show an approved app.',
  },
];

type PermissionStatus = {
  label: string;
  tone: SettingsStatusTone;
  action: 'Open' | 'Fix' | 'Retry';
};

function statusFor(state: PermissionState | null): PermissionStatus {
  if (state === null) return { label: 'Checking', tone: 'neutral', action: 'Retry' };
  if (state === 'granted') return { label: 'Granted', tone: 'success', action: 'Open' };
  if (state === 'not_granted') return { label: 'Not granted', tone: 'attention', action: 'Fix' };
  return { label: "Couldn't verify", tone: 'danger', action: 'Retry' };
}

const UNKNOWN_SNAPSHOT: PermissionSnapshot = {
  platform: 'unknown',
  accessibility: 'unknown',
  screenRecording: 'unknown',
  microphone: 'unknown',
};

export function PermissionsSettingsPage(): React.JSX.Element {
  const [permissions, setPermissions] = useState<PermissionSnapshot | null>(null);
  const [settingUp, setSettingUp] = useState<PermissionKind | null>(null);

  const refreshPermissions = useCallback(async () => {
    try {
      setPermissions(await permissionStatus());
    } catch {
      // A finite native read failed. That is not a user denial, so render the
      // distinct unknown state instead of holding the loading state forever.
      setPermissions(UNKNOWN_SNAPSHOT);
    }
  }, []);

  useEffect(() => {
    void refreshPermissions();
    // The independent native monitor normally updates the page within a
    // second. This bounded visible-page refresh closes the tiny subscribe race
    // where a System Settings change lands between the initial read and event
    // listener registration.
    const timer = window.setInterval(() => {
      void refreshPermissions();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [refreshPermissions]);

  useCoreEvent('perms:changed', (next) => {
    setPermissions(next);
  });

  const systemAccessUnsupported = permissions?.platform === 'unsupported';

  const setup = async (permission: PermissionKind): Promise<void> => {
    setSettingUp(permission);
    try {
      setPermissions(await requestPermissionSetup(permission));
    } catch {
      // A failed setup handoff cannot establish a denial. Show the recovery
      // state, where the person can deliberately retry.
      setPermissions(UNKNOWN_SNAPSHOT);
    } finally {
      setSettingUp(null);
    }
  };

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Permissions"
        description="Exec confirms the access granted to this Mac. Each feature checks only the permission it needs."
        icon={ShieldGlyph}
      />

      {!systemAccessUnsupported && (
        <SettingsGroup title="System access" labelledBy="permissions-system-heading">
          {GRANTS.map((grant) => {
            const state = permissions?.[grant.state] ?? null;
            const status = statusFor(state);
            const granted = state === 'granted';
            return (
              <SettingsRow
                key={grant.id}
                title={grant.title}
                description={grant.description}
                control={(
                  <>
                    <SettingsStatus
                      label={status.label}
                      tone={status.tone}
                      {...(granted ? { icon: CheckGlyph } : {})}
                    />
                    <SettingsButton
                      label={status.action}
                      disabled={settingUp !== null && settingUp !== grant.id}
                      busy={settingUp === grant.id}
                      busyLabel="Opening"
                      icon={granted ? OpenRefGlyph : undefined}
                      ariaLabel={`${status.action} ${grant.title} permission`}
                      onClick={() => {
                        // "Retry" means retry the read, never unexpectedly
                        // present a macOS consent sheet. Setup is reserved for
                        // the explicit Fix and Open actions below.
                        if (state === null || state === 'unknown') {
                          void refreshPermissions();
                          return;
                        }
                        void setup(grant.id);
                      }}
                    />
                  </>
                )}
              />
            );
          })}
        </SettingsGroup>
      )}
    </>
  );
}
