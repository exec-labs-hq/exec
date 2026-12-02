import { invoke } from '@tauri-apps/api/core';
import type { PermissionSnapshot } from './event-contract.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export type PermissionKind = 'accessibility' | 'screen_recording' | 'microphone' | 'input_monitoring';

const MOCK_PERMISSION_SNAPSHOT: PermissionSnapshot = {
  platform: 'unknown',
  accessibility: 'unknown',
  screenRecording: 'unknown',
  microphone: 'unknown',
  inputMonitoring: 'unknown',
};

/** A finite direct read for the Settings page's initial permission status. */
export const permissionStatus = (): Promise<PermissionSnapshot> =>
  isBrowserPreview ? Promise.resolve(MOCK_PERMISSION_SNAPSHOT) : invokeFinite('permission_status');

/**
 * Perform one person-requested setup action for a named macOS grant.
 * The native layer chooses the documented prompt or System Settings path.
 */
export const requestPermissionSetup = (permission: PermissionKind): Promise<PermissionSnapshot> =>
  // A macOS consent sheet is paced by the person, so this intentional exception
  // to finite IPC returns after the operating-system handoff, not a watchdog.
  isBrowserPreview
    ? Promise.resolve(MOCK_PERMISSION_SNAPSHOT)
    : invoke('request_permission_setup', { permission });

/** Select the running app bundle for manual Accessibility setup. */
export const revealAccessibilityApp = (): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('reveal_accessibility_app');
