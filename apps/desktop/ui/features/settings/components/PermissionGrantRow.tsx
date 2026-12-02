import { useEffect, useRef, useState } from 'react';

import { CheckGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import { showErrorToast } from '../../../components/toast.js';
import type { PermissionSnapshot, PermissionState } from '../../../platform/tauri/event-contract.js';
import { revealAccessibilityApp, type PermissionKind } from '../../../platform/tauri/permissions.js';
import {
  SettingsButton,
  SettingsRow,
  SettingsStatus,
  type SettingsStatusTone,
} from '../primitives/public.js';
import type { Grant } from './permission-grants.js';

interface PermissionRowStatus {
  label: string;
  tone: SettingsStatusTone;
  action: 'Open' | 'Fix' | 'Try again';
}

function statusFor(state: PermissionState | null): PermissionRowStatus {
  if (state === null) return { label: 'Checking', tone: 'neutral', action: 'Try again' };
  if (state === 'granted') return { label: 'Granted', tone: 'success', action: 'Open' };
  if (state === 'not_granted') return { label: 'Not granted', tone: 'attention', action: 'Fix' };
  return { label: "Couldn't verify", tone: 'danger', action: 'Try again' };
}

function recoveryGuidance(id: PermissionKind): string {
  if (id === 'input_monitoring') {
    return 'If Exec is missing in Input Monitoring, use + to add the copy shown in Finder. If it is already enabled, remove the existing Exec entry and add it again, then reopen Exec if macOS asks.';
  }
  return 'If Exec is missing in Accessibility, use + to add the copy shown in Finder. If it is already enabled, remove the existing Exec entry first.';
}

export interface PermissionGrantRowProps {
  grant: Grant;
  permissions: PermissionSnapshot | null;
  settingUp: PermissionKind | null;
  refresh: () => Promise<void>;
  setup: (permission: PermissionKind) => Promise<void>;
}

/** One grant, its native status, and the available setup and stale-TCC recovery actions. */
export function PermissionGrantRow({
  grant,
  permissions,
  settingUp,
  refresh,
  setup,
}: PermissionGrantRowProps): React.JSX.Element {
  const state = permissions?.[grant.state] ?? null;
  const status = statusFor(state);
  const granted = state === 'granted';
  const [triedSetup, setTriedSetup] = useState(false);
  const [openingFinder, setOpeningFinder] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const supportsBundleRecovery = grant.id === 'accessibility' || grant.id === 'input_monitoring';
  const showRecovery = supportsBundleRecovery
    && state === 'not_granted'
    && triedSetup
    && settingUp !== grant.id;

  const showInFinder = async (): Promise<void> => {
    setOpeningFinder(true);
    try {
      await revealAccessibilityApp();
    } catch {
      showErrorToast("Couldn't show Exec in Finder.", `perm:${grant.id}:reveal`);
    } finally {
      if (mountedRef.current) setOpeningFinder(false);
    }
  };

  return (
    <SettingsRow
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
              // "Try again" retries the read without presenting a macOS consent sheet.
              if (state === null || state === 'unknown') {
                void refresh();
                return;
              }
              if (supportsBundleRecovery && state === 'not_granted') {
                setTriedSetup(true);
              }
              void setup(grant.id);
            }}
          />
        </>
      )}
    >
      {showRecovery && (
        <div className="grid justify-items-start gap-2">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            {recoveryGuidance(grant.id)}
          </p>
          <SettingsButton
            label="Show in Finder"
            ariaLabel="Show Exec in Finder"
            variant="quiet"
            busy={openingFinder}
            busyLabel="Opening Finder"
            onClick={() => void showInFinder()}
          />
        </div>
      )}
    </SettingsRow>
  );
}
