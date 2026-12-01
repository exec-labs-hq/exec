import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { invokeFinite } from '../tauri/client.js';
import { isOssMode } from './oss-mode.js';

export type OssProviderSource = 'saved' | 'env' | 'none';

export interface OssProviderFieldStatus {
  configured: boolean;
  maskedHint: string | null;
  source: OssProviderSource;
}

export interface OssProvidersStatus {
  ossMode: boolean;
  gemini: OssProviderFieldStatus;
  openrouter: OssProviderFieldStatus;
}

export interface OssProvidersPatch {
  geminiApiKey?: string | null;
  openrouterApiKey?: string | null;
}

export interface OssSessionReceipt {
  authEpoch: number;
  becameSignedIn: boolean;
}

export interface OssOpenSettingsPayload {
  section?: string;
}

const UNCONFIGURED_FIELD: OssProviderFieldStatus = { configured: false, maskedHint: null, source: 'none' };
const providerListeners = new Set<(status: OssProvidersStatus) => void>();
const openSettingsListeners = new Set<(payload?: OssOpenSettingsPayload) => void>();

let previewGemini: OssProviderFieldStatus = UNCONFIGURED_FIELD;
let previewOpenrouter: OssProviderFieldStatus = UNCONFIGURED_FIELD;

function inBrowserPreview(): boolean {
  return import.meta.env?.DEV === true && typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window);
}

/** Mirrors the native `masked_hint`: no plaintext below 16 characters, then `****` plus the last four. */
export function ossMaskedHint(secret: string): string {
  const chars = [...secret.trim()];
  return chars.length >= 16 ? `****${chars.slice(-4).join('')}` : '********';
}

function applyPreviewField(current: OssProviderFieldStatus, next: string | null | undefined): OssProviderFieldStatus {
  if (next === undefined) return current;
  const trimmed = typeof next === 'string' ? next.trim() : '';
  if (!trimmed) return UNCONFIGURED_FIELD;
  if (trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) {
    throw { code: 'invalid_api_key', message: 'Invalid API key.', retryable: false };
  }
  const maskedHint = ossMaskedHint(trimmed);
  return { configured: true, maskedHint, source: 'saved' };
}

let sharedProvidersListener: Promise<UnlistenFn> | null = null;

export function resetOssProvidersPreviewForTests(): void {
  previewGemini = UNCONFIGURED_FIELD;
  previewOpenrouter = UNCONFIGURED_FIELD;
  providerListeners.clear();
  openSettingsListeners.clear();
  if (sharedProvidersListener !== null) {
    const active = sharedProvidersListener;
    sharedProvidersListener = null;
    void active.then((unlisten) => unlisten()).catch(() => undefined);
  }
}

export function ossProvidersGet(): Promise<OssProvidersStatus> {
  if (inBrowserPreview()) {
    return Promise.resolve({ ossMode: isOssMode(), gemini: previewGemini, openrouter: previewOpenrouter });
  }
  return invokeFinite<OssProvidersStatus>('oss_providers_get');
}

export async function ossProvidersSave(patch: OssProvidersPatch): Promise<OssProvidersStatus> {
  if (inBrowserPreview()) {
    previewGemini = applyPreviewField(previewGemini, patch.geminiApiKey);
    previewOpenrouter = applyPreviewField(previewOpenrouter, patch.openrouterApiKey);
    const next: OssProvidersStatus = { ossMode: isOssMode(), gemini: previewGemini, openrouter: previewOpenrouter };
    for (const listener of providerListeners) listener(next);
    return next;
  }
  const updated = await invokeFinite<OssProvidersStatus>('oss_providers_save', { patch });
  for (const listener of providerListeners) listener(updated);
  return updated;
}

export function syncOssSession(): Promise<OssSessionReceipt> {
  if (inBrowserPreview()) {
    return Promise.resolve({ authEpoch: 1, becameSignedIn: true });
  }
  return invokeFinite<OssSessionReceipt>('sync_oss_session');
}

export function onOssProvidersChanged(handler: (status: OssProvidersStatus) => void): Promise<UnlistenFn> {
  providerListeners.add(handler);
  if (inBrowserPreview()) {
    return Promise.resolve(() => { providerListeners.delete(handler); });
  }
  if (sharedProvidersListener === null) {
    sharedProvidersListener = listen<OssProvidersStatus>('oss:providers_changed', (event) => {
      for (const listener of providerListeners) listener(event.payload);
    }).catch((err: unknown) => {
      sharedProvidersListener = null;
      throw err;
    });
  }
  const currentShared = sharedProvidersListener;
  return currentShared.then((unlisten) => () => {
    providerListeners.delete(handler);
    if (providerListeners.size === 0 && sharedProvidersListener === currentShared) {
      sharedProvidersListener = null;
      unlisten();
    }
  });
}

export function openOssGeneralSettings(): void {
  for (const listener of openSettingsListeners) listener({ section: 'general' });
}

export function onOssOpenSettings(handler: (payload?: OssOpenSettingsPayload) => void): Promise<UnlistenFn> {
  openSettingsListeners.add(handler);
  if (inBrowserPreview()) {
    return Promise.resolve(() => { openSettingsListeners.delete(handler); });
  }
  let disposed = false;
  return listen<OssOpenSettingsPayload>('oss:open_settings', (event) => {
    if (!disposed) handler(event.payload);
  }).then((unlisten) => () => {
    disposed = true;
    openSettingsListeners.delete(handler);
    unlisten();
  }, (reason: unknown) => {
    // A failed subscription must not leave its handler registered for the life of the window.
    disposed = true;
    openSettingsListeners.delete(handler);
    throw reason;
  });
}
