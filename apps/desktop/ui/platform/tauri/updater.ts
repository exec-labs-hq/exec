import { useEffect, useSyncExternalStore } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { createLogger } from '../logging/index.js';
import { invokeFinite } from './client.js';
import { EVENTS } from './event-contract.js';
import { isBrowserPreview } from './runtime.js';

const log = createLogger('updater');

export type AppUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'unconfigured';

export type InstallBlockReason =
  | 'not_app_bundle'
  | 'mounted_dmg'
  | 'translocated'
  | 'read_only_location';

export interface AvailableAppUpdate {
  version: string;
  pubDate: string | null;
  notes: string | null;
  totalBytes: number;
}

export interface AppUpdateFailure {
  message: string;
  retryable: boolean;
}

export interface AppUpdateSnapshot {
  currentVersion: string;
  phase: AppUpdatePhase;
  available: AvailableAppUpdate | null;
  downloadedBytes: number;
  totalBytes: number | null;
  canInstallInPlace: boolean;
  installBlockReason: InstallBlockReason | null;
  checkedAtMs: number | null;
  failure: AppUpdateFailure | null;
}

const PREVIEW_SNAPSHOT: AppUpdateSnapshot = {
  currentVersion: '0.1.0',
  phase: 'up_to_date',
  available: null,
  downloadedBytes: 0,
  totalBytes: null,
  canInstallInPlace: true,
  installBlockReason: null,
  checkedAtMs: null,
  failure: null,
};

const FALLBACK_IDLE_SNAPSHOT: AppUpdateSnapshot = {
  ...PREVIEW_SNAPSHOT,
  currentVersion: '',
  phase: 'idle',
};

const listeners = new Set<() => void>();
let latestSnapshot: AppUpdateSnapshot | null = null;
let snapshotEpoch = 0;
let initialCheckStarted = false;
let lastRecheckAttemptMs: number | null = null;
let initialStatusInFlight: Promise<AppUpdateSnapshot> | null = null;
let sharedListener: Promise<UnlistenFn> | null = null;

function inPreviewMode(): boolean {
  return isBrowserPreview && typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window);
}

function publishSnapshot(next: AppUpdateSnapshot): AppUpdateSnapshot {
  latestSnapshot = next;
  for (const listener of listeners) listener();
  return next;
}

function ensureSharedEventSubscription(): void {
  if (inPreviewMode() || sharedListener !== null || listeners.size === 0) return;
  const activePromise = listen<AppUpdateSnapshot>(EVENTS.appUpdateStatus, (event) => {
    snapshotEpoch += 1;
    publishSnapshot(event.payload);
  }).catch((error: unknown) => {
    if (sharedListener === activePromise) sharedListener = null;
    log.warn('failed to subscribe to update events', { error });
    throw error;
  });
  sharedListener = activePromise;
}

async function runUpdateMutation(command: string): Promise<AppUpdateSnapshot> {
  if (inPreviewMode()) {
    snapshotEpoch += 1;
    return publishSnapshot(PREVIEW_SNAPSHOT);
  }
  const requestEpoch = ++snapshotEpoch;
  const next = await invokeFinite<AppUpdateSnapshot>(command);
  return snapshotEpoch === requestEpoch ? publishSnapshot(next) : (latestSnapshot ?? next);
}

/** Read the current native update snapshot without contacting the remote feed. */
export async function appUpdateStatus(): Promise<AppUpdateSnapshot> {
  if (inPreviewMode()) {
    snapshotEpoch += 1;
    return publishSnapshot(PREVIEW_SNAPSHOT);
  }
  const startEpoch = snapshotEpoch;
  const next = await invokeFinite<AppUpdateSnapshot>('app_update_status');
  if (snapshotEpoch === startEpoch) {
    snapshotEpoch += 1;
    return publishSnapshot(next);
  }
  return latestSnapshot ?? next;
}

/** Check the signed release feed for a newer Exec version. */
export function appUpdateCheck(): Promise<AppUpdateSnapshot> {
  return runUpdateMutation('app_update_check');
}

/** Start single-flight background download, verification, and bundle swap. */
export function appUpdateInstall(): Promise<AppUpdateSnapshot> {
  return runUpdateMutation('app_update_install');
}

/** Cancel an in-flight update download before bundle replacement begins. */
export function appUpdateCancel(): Promise<AppUpdateSnapshot> {
  return runUpdateMutation('app_update_cancel');
}

/** Run one silent background update check per renderer session. */
export function ensureInitialUpdateCheckOnce(): void {
  if (initialCheckStarted) return;
  initialCheckStarted = true;
  if (inPreviewMode()) {
    if (latestSnapshot === null) publishSnapshot(PREVIEW_SNAPSHOT);
    return;
  }
  const load = initialStatusInFlight ?? appUpdateStatus();
  initialStatusInFlight = load;
  void load
    .then(async (status) => {
      if (status.phase === 'idle') {
        lastRecheckAttemptMs = Date.now();
        await appUpdateCheck();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (initialStatusInFlight === load) initialStatusInFlight = null;
    });
}

/** Subscribe to synchronized module-level update snapshots. */
export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  ensureSharedEventSubscription();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && sharedListener !== null) {
      const active = sharedListener;
      sharedListener = null;
      void active.then((unlisten) => unlisten()).catch(() => undefined);
    }
  };
}

/** Snapshot selector for `useSyncExternalStore`. */
export function getAppUpdateSnapshot(): AppUpdateSnapshot {
  if (latestSnapshot !== null) return latestSnapshot;
  return inPreviewMode() ? PREVIEW_SNAPSHOT : FALLBACK_IDLE_SNAPSHOT;
}

/** True when Settings navigation should show an update indicator on General. */
export function hasActionableAppUpdate(snapshot: AppUpdateSnapshot): boolean {
  return snapshot.phase === 'available' || snapshot.phase === 'downloading'
    || snapshot.phase === 'verifying' || snapshot.phase === 'installing';
}

/** A long-running session re-checks when the window regains focus after this long without a check. */
export const APP_UPDATE_RECHECK_AFTER_MS = 6 * 60 * 60 * 1000;

/** Pure rule: only a settled, unconfigured-free state is re-checked, and never more than once per window. */
export function shouldRecheckAppUpdate(snapshot: AppUpdateSnapshot, lastAttemptMs: number | null, nowMs: number): boolean {
  if (snapshot.phase !== 'idle' && snapshot.phase !== 'up_to_date') return false;
  const last = Math.max(snapshot.checkedAtMs ?? 0, lastAttemptMs ?? 0);
  return nowMs - last >= APP_UPDATE_RECHECK_AFTER_MS;
}


function recheckIfStale(): void {
  if (inPreviewMode() || !shouldRecheckAppUpdate(getAppUpdateSnapshot(), lastRecheckAttemptMs, Date.now())) return;
  lastRecheckAttemptMs = Date.now();
  void appUpdateCheck().catch((error: unknown) => log.warn('background update check failed', { error }));
}

/**
 * Keeps an update indicator in sync and checks for updates without Settings being open: once at startup,
 * then on focus once the last check is stale. Event-driven, so an idle app runs no timer.
 */
export function useAppUpdateBadge(): boolean {
  const hasUpdate = useSyncExternalStore(
    subscribeAppUpdate,
    () => hasActionableAppUpdate(getAppUpdateSnapshot()),
    () => false,
  );
  useEffect(() => {
    ensureInitialUpdateCheckOnce();
    window.addEventListener('focus', recheckIfStale);
    return () => window.removeEventListener('focus', recheckIfStale);
  }, []);
  return hasUpdate;
}

/** Reset module-level state between unit tests. */
export function resetAppUpdaterForTests(): void {
  listeners.clear();
  latestSnapshot = null;
  snapshotEpoch += 1;
  initialCheckStarted = false;
  lastRecheckAttemptMs = null;
  initialStatusInFlight = null;
  if (sharedListener !== null) {
    const active = sharedListener;
    sharedListener = null;
    void active.then((unlisten) => unlisten()).catch(() => undefined);
  }
}
