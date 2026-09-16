import { deserializeWorkspaceTabs } from './deserialization-v1.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from './limits.js';
import { serializeWorkspaceTabs } from './serialization-v1.js';
import type { WorkspaceTabsState } from './state.js';

const STORAGE_PREFIX = 'exec:workspace-tabs:';

type StoragePort = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function getStorage(): StoragePort | null {
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    return window.localStorage;
  }
  if (typeof globalThis !== 'undefined'
    && (globalThis as { localStorage?: StoragePort }).localStorage) {
    return (globalThis as { localStorage?: StoragePort }).localStorage ?? null;
  }
  return null;
}

export function loadStoredWorkspaceTabs(threadId: string): WorkspaceTabsState | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${threadId}`);
    return raw ? deserializeWorkspaceTabs(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredWorkspaceTabs(threadId: string, state: WorkspaceTabsState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const pruned = pruneWorkspaceTabs(state, MAX_WORKSPACE_TABS);
    storage.setItem(`${STORAGE_PREFIX}${threadId}`, serializeWorkspaceTabs(pruned));
  } catch {
    // Browser storage can be unavailable or full. The live tab state remains
    // usable; only restoration is skipped for this browser session.
  }
}

export function removeStoredWorkspaceTabs(threadId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(`${STORAGE_PREFIX}${threadId}`);
  } catch {
    // Saving workspace convenience state must not make the active UI unusable.
  }
}
