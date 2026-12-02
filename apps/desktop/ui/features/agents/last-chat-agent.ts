import { useEffect, useSyncExternalStore } from 'react';

/** Account-scoped preference for the chat agent used last (`New chat` default). */
const LEGACY_KEY = 'exec.lastChatAgent';
const SCOPED_KEY = 'exec.lastChatAgent.byAccount';
const CHANGE_EVENT = 'exec:last-chat-agent';
const MAX_ACCOUNTS = 8;
const MAX_STORAGE_BYTES = 8 * 1024;

export interface LastChatAgent { harnessId: string; modelId: string | null }
let activeScope: string | null | undefined;
const validAccountId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\p{Cc}/u.test(value);
function parseEntry(value: unknown): LastChatAgent | null {
  if (typeof value !== 'object' || value === null) return null;
  const { harnessId, modelId } = value as Record<string, unknown>;
  if (typeof harnessId !== 'string' || harnessId === '') return null;
  return { harnessId, modelId: typeof modelId === 'string' ? modelId : null };
}

function readScopedMap(): Record<string, LastChatAgent> {
  try {
    const raw = window.localStorage.getItem(SCOPED_KEY);
    if (!raw || raw.length > MAX_STORAGE_BYTES) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, LastChatAgent> = {};
    for (const [account, item] of Object.entries(parsed)) {
      const valid = validAccountId(account) ? parseEntry(item) : null;
      if (valid) out[account] = valid;
    }
    return out;
  } catch {
    return {};
  }
}

/** Sets the active user scope (`undefined` restores legacy un-scoped mode for tests). */
export function setLastChatAgentAccountScope(userId: string | null | undefined): void {
  const next = userId === undefined ? undefined : (validAccountId(userId) ? userId : null);
  if (activeScope === next) return;
  activeScope = next;
  try {
    if (next !== undefined) window.localStorage.removeItem(LEGACY_KEY);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Storage or event errors must not break navigation.
  }
}

export function useLastChatAgentAccountScope(userId: string | null): void {
  setLastChatAgentAccountScope(userId);
  useEffect(() => () => setLastChatAgentAccountScope(null), []);
}

export function useLastChatAgentId(userId?: string | null): string | null {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener(CHANGE_EVENT, notify);
      return () => window.removeEventListener(CHANGE_EVENT, notify);
    },
    () => readLastChatAgent(userId)?.harnessId ?? null,
    () => null,
  );
}

export function rememberLastChatAgent(harnessId: string, modelId: string | null, userId?: string | null): void {
  const scope = userId !== undefined ? (validAccountId(userId) ? userId : null) : activeScope;
  if (scope === null) return;
  try {
    if (scope === undefined) {
      window.localStorage.setItem(LEGACY_KEY, JSON.stringify({ harnessId, modelId }));
    } else {
      const entries = Object.entries(readScopedMap()).filter(([key]) => key !== scope);
      entries.push([scope, { harnessId, modelId }]);
      const serialized = JSON.stringify(Object.fromEntries(entries.slice(-MAX_ACCOUNTS)));
      if (serialized.length <= MAX_STORAGE_BYTES) window.localStorage.setItem(SCOPED_KEY, serialized);
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // A preference that cannot be saved is not worth an error.
  }
}

export function readLastChatAgent(userId?: string | null): LastChatAgent | null {
  const scope = userId !== undefined ? (validAccountId(userId) ? userId : null) : activeScope;
  if (scope === null) return null;
  try {
    if (scope !== undefined) return readScopedMap()[scope] ?? null;
    const raw = window.localStorage.getItem(LEGACY_KEY);
    return raw === null ? null : parseEntry(JSON.parse(raw));
  } catch {
    return null;
  }
}
