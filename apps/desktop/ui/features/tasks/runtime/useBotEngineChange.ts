import { useCallback, useRef } from 'react';
import { harnessPersonalEngineUpdate } from '../../../platform/tauri/harness/personal-identity.js';
import { notifyPersonalIdentityChange } from '../model/personal-identity-changes.js';
import type { TaskSessionPorts, TaskSessionTicket } from './task-session-ports.js';

/** Both typed and spoken controls commit through one owned native operation, never a new chat. */
export function useBotEngineChange(ports: TaskSessionPorts, capture: (background?: boolean) => TaskSessionTicket, invalidate: (id: string) => void) {
  const pending = useRef(new Set<string>());
  const change = useCallback(async (conversationId: string, selection: { harnessId: string; modelId: string | null }): Promise<void> => {
    const ticket = capture(true);
    ticket.assertCurrent();
    if (!ports.userId) throw new Error('Sign in to change this bot.');
    const key = JSON.stringify([ports.userId, conversationId]);
    if (pending.current.has(key)) throw new Error('An agent change is already in progress. Try again when it finishes.');
    pending.current.add(key);
    try {
      const result = await harnessPersonalEngineUpdate(conversationId, selection);
      ticket.assertCurrent();
      if (!result.ok) throw new Error(result.code === 'read_only'
        ? 'This bot is archived. Restore it before changing its agent.' : 'This bot cannot be changed right now. Try again.');
      const identity = result.identity;
      if (identity.conversationId !== conversationId || identity.harnessId !== selection.harnessId
        || identity.modelId !== selection.modelId) throw new Error('The agent change could not be confirmed. Reopen this bot to check.');
      invalidate(conversationId);
      if (ports.taskPendingReadyRef.current?.binding.sessionId === conversationId) ports.taskPendingReadyRef.current = null;
      ports.setRestoredConversationSnapshots(current => {
        const snapshot = current[conversationId]
          ?? (ports.activeTaskSnapshot?.binding.id === conversationId ? ports.activeTaskSnapshot : undefined);
        if (!snapshot) return current;
        return { ...current, [conversationId]: { ...snapshot, binding: { ...snapshot.binding,
          harnessId: identity.harnessId, selectedModelId: identity.modelId, nativeSessionId: null, adapterVersion: null, state: 'idle',
        } } };
      });
      notifyPersonalIdentityChange(ports.userId, conversationId);
      await ports.refreshTasks(ticket.current).catch(() => undefined);
      ticket.assertCurrent();
    } finally { pending.current.delete(key); }
  }, [ports, capture, invalidate]);
  const isChanging = useCallback((conversationId: string | null): boolean => conversationId !== null
    && pending.current.has(JSON.stringify([ports.userId, conversationId])), [ports.userId]);
  return { change, isChanging };
}
