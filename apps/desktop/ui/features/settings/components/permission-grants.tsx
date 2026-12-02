/**
 * macOS permission grants as rows a person can act on in Settings > Permissions.
 *
 * The rows pull an authoritative native snapshot on mount and subscribe only for later
 * changes. They are deliberately independent of Voice Input and focused-app tracking.
 */
import { useCallback, useEffect, useState } from 'react';

import {
  permissionStatus,
  requestPermissionSetup,
  type PermissionKind,
} from '../../../platform/tauri/permissions.js';
import { showErrorToast } from '../../../components/toast.js';
import type { PermissionSnapshot } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/use-core-event.js';

export { PermissionGrantRow, type PermissionGrantRowProps } from './PermissionGrantRow.js';

export type Grant = {
  id: PermissionKind;
  state: 'accessibility' | 'screenRecording' | 'microphone' | 'inputMonitoring';
  title: string;
  description: string;
};

export const GRANTS: ReadonlyArray<Grant> = [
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
    description: 'Needed for window awareness, to operate an approved app, and to type dictation into other apps.',
  },
  {
    id: 'input_monitoring',
    state: 'inputMonitoring',
    title: 'Input Monitoring',
    description: 'Needed so Exec can hear the keys you hold to talk, from any app.',
  },
  {
    id: 'screen_recording',
    state: 'screenRecording',
    title: 'Screen Recording',
    description: 'Needed when a task asks about what is on screen, and to show an approved app. When you ask about your screen, a screenshot and screen text go to your coding agent. The agent and its provider may retain this content in conversation history. Exec checks known sensitive apps and fields before sharing. Drawing on your screen while you hold the voice key is different: it sends that whole screen as it is to the voice and saves a copy in ~/exec/overlay-drawings.',
  },
];

const UNKNOWN_SNAPSHOT: PermissionSnapshot = {
  platform: 'unknown',
  accessibility: 'unknown',
  screenRecording: 'unknown',
  microphone: 'unknown',
  inputMonitoring: 'unknown',
};

/** The current snapshot and the one setup action that may be in flight. */
export function usePermissionGrants(): {
  permissions: PermissionSnapshot | null;
  settingUp: PermissionKind | null;
  refresh: () => Promise<void>;
  setup: (permission: PermissionKind) => Promise<void>;
} {
  const [permissions, setPermissions] = useState<PermissionSnapshot | null>(null);
  const [settingUp, setSettingUp] = useState<PermissionKind | null>(null);

  const refresh = useCallback(async () => {
    try {
      setPermissions(await permissionStatus());
    } catch {
      // A finite native read failed. That is not a user denial, so render the
      // distinct unknown state instead of holding the loading state forever.
      setPermissions(UNKNOWN_SNAPSHOT);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // The independent native monitor normally updates the page within a
    // second. This bounded visible-page refresh closes the tiny subscribe race
    // where a System Settings change lands between the initial read and event
    // listener registration.
    const timer = window.setInterval(() => {
      void refresh();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useCoreEvent('perms:changed', (next) => {
    setPermissions(next);
  });

  const setup = async (permission: PermissionKind): Promise<void> => {
    setSettingUp(permission);
    try {
      setPermissions(await requestPermissionSetup(permission));
    } catch {
      // A failed setup handoff must not clobber already-verified permission states.
      const grant = GRANTS.find((item) => item.id === permission);
      showErrorToast(
        `Couldn't open ${grant?.title ?? 'system'} permission settings. Try again.`,
        `perm:setup:${permission}`,
      );
    } finally {
      setSettingUp(null);
    }
  };

  return { permissions, settingUp, refresh, setup };
}
