import { useSyncExternalStore } from 'react';

/**
 * The chat agent a person used last, so `New chat` can commit instead of ask.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 *
 * The `+` menu used to open a blank "choose an agent" tab while the same agents
 * sat three rows below it in that very menu. Removing the intermediate chooser
 * only works if `New chat` knows what to pick, and picking whatever happens to
 * be first in the inventory would mean the menu's fastest path lands somewhere
 * arbitrary.
 *
 * This is a preference, not state: losing it costs one extra click, so it is
 * stored in `localStorage` rather than the durable ledger, and every failure is
 * swallowed. Private-mode restrictions and a full quota both degrade to "no
 * memory of last time", which is exactly the first-run behaviour.
 */
const STORAGE_KEY = 'exec.lastChatAgent';
const CHANGE_EVENT = 'exec:last-chat-agent';

/** Re-renders when the remembered agent changes; the value is the harness id. */
export function useLastChatAgentId(): string | null {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener(CHANGE_EVENT, notify);
      return () => window.removeEventListener(CHANGE_EVENT, notify);
    },
    () => readLastChatAgent()?.harnessId ?? null,
    () => null,
  );
}

export interface LastChatAgent {
  harnessId: string;
  modelId: string | null;
}

export function rememberLastChatAgent(harnessId: string, modelId: string | null): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ harnessId, modelId }));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // A preference that cannot be saved is not worth an error.
  }
}

/**
 * The remembered agent, or `null`.
 *
 * Never trusted on its own: the caller must confirm the agent is still ready,
 * because a tool can be uninstalled between sessions and a stored id is not
 * evidence that it still exists.
 */
export function readLastChatAgent(): LastChatAgent | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { harnessId, modelId } = parsed as Record<string, unknown>;
    if (typeof harnessId !== 'string' || harnessId === '') return null;
    return { harnessId, modelId: typeof modelId === 'string' ? modelId : null };
  } catch {
    return null;
  }
}
