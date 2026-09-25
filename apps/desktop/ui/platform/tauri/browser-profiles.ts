import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import type { BrowserImportResult } from './browser.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/**
 * The built-in browser's profiles. Mirrors src/browser/profile/commands.rs.
 *
 * Each profile has its own sign-ins, history, and saved passwords, and one is
 * in use. New tabs open on it; an open tab moves to it when reloaded.
 */

/** One profile. */
export interface BrowserProfile {
  id: string;
  name: string;
  email: string | null;
  /** A `data:` URL of the account picture. */
  picture: string | null;
  /** The Chrome profile folder it syncs from, when linked. */
  chromeFolder: string | null;
  createdMs: number;
  /** When it last imported or synced; null once its data is cleared. */
  syncedMs: number | null;
}

export interface BrowserProfiles {
  activeId: string;
  profiles: BrowserProfile[];
  /** More profiles need macOS 14. */
  canAdd: boolean;
}

export function browserProfiles(): Promise<BrowserProfiles | null> {
  if (isBrowserPreview) return Promise.resolve(null);
  return invokeFinite('browser_profiles');
}

/** Use another profile: new tabs open on it, open tabs once reloaded. */
export function browserProfileSwitch(id: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_profile_switch', { id });
}

/** Add an empty profile and use it. Resolves to its id. */
export function browserProfileCreate(): Promise<string> {
  if (isBrowserPreview) return Promise.reject(new Error('Profiles need the Exec app.'));
  return invokeFinite('browser_profile_create');
}

/** Sync a profile from the Chrome profile it is linked to. */
export function browserProfileSync(id: string): Promise<BrowserImportResult> {
  if (isBrowserPreview) return Promise.resolve({ cookiesImported: 0, passwordsImported: 0, historyImported: 0 });
  return invokeFinite('browser_profile_sync', { id });
}

/** Remove a profile that is not in use, with all of its data. */
export function browserProfileDelete(id: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_profile_delete', { id });
}

/** Fires when profiles are added, removed, synced, or switched. */
export function onBrowserProfilesChanged(handler: () => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen('browser://profiles', () => handler());
}
