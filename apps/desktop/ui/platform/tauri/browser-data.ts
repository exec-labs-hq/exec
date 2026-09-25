import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/**
 * The built-in browser's personal data: history and saved passwords.
 *
 * Mirrors src/browser/history and src/browser/passwords. Passwords never
 * cross this boundary: the UI lists logins, answers "Save password?", and asks
 * native code to fill a login straight into the page.
 */

/** One history row (one per address, at its latest visit). */
export interface BrowserHistoryEntry {
  url: string;
  title: string;
  visitCount: number;
  lastVisitMs: number;
}

/** One saved login. Never includes the password. */
export interface BrowserSavedLogin {
  id: string;
  origin: string;
  username: string;
  lastUsedMs: number;
}

/** A sign-in the page just submitted that the toolbar may offer to save. */
export interface BrowserPasswordOffer {
  id: string;
  origin: string;
  username: string;
  update: boolean;
}

export interface BrowserHistoryQuery {
  query?: string;
  beforeMs?: number;
  limit?: number;
}

export function browserHistoryList(query: BrowserHistoryQuery = {}): Promise<BrowserHistoryEntry[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite('browser_history_list', { ...query });
}

export function browserHistorySuggest(text: string): Promise<BrowserHistoryEntry[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite('browser_history_suggest', { text });
}

/** Site icons (`data:` URLs) for visited sites that have one, by site name. */
export function browserHistoryIcons(hosts: string[]): Promise<Record<string, string>> {
  if (isBrowserPreview || hosts.length === 0) return Promise.resolve({});
  return invokeFinite('browser_history_icons', { hosts });
}

export function browserHistoryDelete(url: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_history_delete', { url });
}

export function browserHistoryClear(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_history_clear');
}

export function browserPasswordsList(): Promise<BrowserSavedLogin[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite('browser_passwords_list');
}

/** Saved logins for the site the tab is on now. */
export function browserPasswordsForTab(label: string): Promise<BrowserSavedLogin[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite('browser_passwords_for_tab', { label });
}

/** Fill one saved login into the tab's page. */
export function browserPasswordFill(label: string, id: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_password_fill', { label, id });
}

/** Answer "Save password?" for the tab's current offer. */
export function browserPasswordAnswer(label: string, offerId: string, save: boolean): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_password_answer', { label, offerId, save });
}

export function browserPasswordDelete(id: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_password_delete', { id });
}

export function onBrowserPasswordOffer(
  label: string,
  handler: (offer: BrowserPasswordOffer) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<BrowserPasswordOffer>(`browser://${label}/password-offer`, (event) => handler(event.payload));
}
