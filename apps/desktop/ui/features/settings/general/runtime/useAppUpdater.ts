import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { safeToastText, showErrorToast } from '../../../../components/toast.js';
import {
  appUpdateCancel,
  appUpdateCheck,
  appUpdateInstall,
  ensureInitialUpdateCheckOnce,
  getAppUpdateSnapshot,
  subscribeAppUpdate,
  type AppUpdateFailure,
  type AppUpdatePhase,
  type AppUpdateSnapshot,
} from '../../../../platform/tauri/updater.js';

const CHECK_FAILURE_FALLBACK = "Couldn't check for updates. Check your connection and try again.";
const INSTALL_FAILURE_FALLBACK = "Couldn't install the update. Try again.";
const CANCEL_FAILURE_FALLBACK = "Couldn't cancel the update. Try again.";

const FORBIDDEN_COPY_PATTERN =
  /https?:\/\/|\/Users\/|\/Applications\/|\/private\/|\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC|SIGKILL|SIGTERM)\b/i;

function isInstallPhase(phase: AppUpdatePhase): boolean {
  return phase === 'downloading' || phase === 'verifying' || phase === 'installing' || phase === 'restarting';
}

function sanitizeFailureCopy(raw: string | undefined, fallback: string): string {
  if (!raw || FORBIDDEN_COPY_PATTERN.test(raw)) return fallback;
  return safeToastText(raw, fallback);
}

export interface UseAppUpdaterResult {
  snapshot: AppUpdateSnapshot;
  checking: boolean;
  installing: boolean;
  cancelling: boolean;
  onCheck: () => void;
  onInstall: () => void;
  onCancel: () => void;
}

/** Synchronizes Settings software-update UI with the native macOS updater. */
export function useAppUpdater(): UseAppUpdaterResult {
  const snapshot = useSyncExternalStore(subscribeAppUpdate, getAppUpdateSnapshot, getAppUpdateSnapshot);
  const [checkPending, setCheckPending] = useState(false);
  const [installPending, setInstallPending] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);

  const activeInstallRef = useRef(false);
  const prevPhaseRef = useRef<AppUpdatePhase>(snapshot.phase);
  const toastedFailureRef = useRef<AppUpdateFailure | null>(null);

  useEffect(() => {
    ensureInitialUpdateCheckOnce();
  }, []);

  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = snapshot.phase;
    const wasInstalling = isInstallPhase(prevPhase) || activeInstallRef.current;
    if (isInstallPhase(snapshot.phase)) {
      activeInstallRef.current = true;
      return;
    }
    activeInstallRef.current = false;
    if (wasInstalling && snapshot.failure !== null && snapshot.failure !== toastedFailureRef.current) {
      toastedFailureRef.current = snapshot.failure;
      showErrorToast(sanitizeFailureCopy(snapshot.failure.message, INSTALL_FAILURE_FALLBACK), 'app:update');
    }
  }, [snapshot]);

  const onCheck = useCallback(() => {
    if (checkPending || snapshot.phase === 'checking' || isInstallPhase(snapshot.phase)) return;
    setCheckPending(true);
    void appUpdateCheck()
      .then((next) => {
        if (next.failure !== null) {
          toastedFailureRef.current = next.failure;
          showErrorToast(sanitizeFailureCopy(next.failure.message, CHECK_FAILURE_FALLBACK), 'app:update');
        }
      })
      .catch(() => showErrorToast(CHECK_FAILURE_FALLBACK, 'app:update'))
      .finally(() => setCheckPending(false));
  }, [checkPending, snapshot.phase]);

  const onInstall = useCallback(() => {
    if (installPending || isInstallPhase(snapshot.phase)) return;
    setInstallPending(true);
    activeInstallRef.current = true;
    void appUpdateInstall()
      .then((next) => {
        if (next.failure !== null) {
          activeInstallRef.current = false;
          toastedFailureRef.current = next.failure;
          showErrorToast(sanitizeFailureCopy(next.failure.message, INSTALL_FAILURE_FALLBACK), 'app:update');
        }
      })
      .catch(() => {
        activeInstallRef.current = false;
        showErrorToast(INSTALL_FAILURE_FALLBACK, 'app:update');
      })
      .finally(() => setInstallPending(false));
  }, [installPending, snapshot.phase]);

  const onCancel = useCallback(() => {
    if (cancelPending || snapshot.phase !== 'downloading') return;
    setCancelPending(true);
    void appUpdateCancel()
      .catch(() => showErrorToast(CANCEL_FAILURE_FALLBACK, 'app:update'))
      .finally(() => setCancelPending(false));
  }, [cancelPending, snapshot.phase]);

  return {
    snapshot,
    checking: checkPending || snapshot.phase === 'checking',
    installing: installPending,
    cancelling: cancelPending,
    onCheck,
    onInstall,
    onCancel,
  };
}
