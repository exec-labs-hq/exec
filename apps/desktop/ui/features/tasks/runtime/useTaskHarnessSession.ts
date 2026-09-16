import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { resolveSessionTarget, type SessionTargetRequest } from '../../conversations/public.js';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import {
  createHarnessSession,
  invokeHarnessCommand,
  sendHarnessText,
} from '../../../platform/tauri/harness/sessions.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;

interface UseTaskHarnessSessionOptions {
  activeTaskConversationId: string | null;
  activeTaskConversationRef: MutableRefObject<string | null>;
  activeTaskReady: HarnessSessionReady | undefined;
  activeTaskSnapshot: HarnessConversationSnapshot | undefined;
  harnessReadyByConversation: MutableRefObject<Record<string, HarnessSessionReady>>;
  refreshTasks: () => Promise<void>;
  resumeManagedConversation: (conversationId: string) => Promise<HarnessSessionReady>;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setRouteDirect: (route: string) => void;
  setTaskWorkspaceError: Dispatch<SetStateAction<string | null>>;
  taskPendingReadyRef: MutableRefObject<HarnessSessionReady | null>;
}

/** Owns task-specific Harness session creation, submission, and live-task activation. */
export function useTaskHarnessSession({
  activeTaskConversationId,
  activeTaskConversationRef,
  activeTaskReady,
  activeTaskSnapshot,
  harnessReadyByConversation,
  refreshTasks,
  resumeManagedConversation,
  setActiveTaskConversationId,
  setActiveThreadId,
  setRestoredConversationSnapshots,
  setRouteDirect,
  setTaskWorkspaceError,
  taskPendingReadyRef,
}: UseTaskHarnessSessionOptions): {
  ensureTaskHarnessSession: (
    scopeId: string | null,
    request: SessionTargetRequest,
    reuseActiveConversation: boolean,
  ) => Promise<HarnessSessionReady>;
  invokeTaskHarnessCommand: (
    conversationId: string,
    commandId: string,
    commandSlash: string,
    argumentText: string | null,
  ) => Promise<void>;
  submitTaskHarnessText: (
    text: string,
    pastedText: readonly { text: string }[],
    _displayText: string,
    ready: HarnessSessionReady,
    effort?: string | null,
  ) => Promise<void>;
} {
  const activateTaskConversation = useCallback(async (conversationId: string): Promise<void> => {
    if (taskPendingReadyRef.current?.binding.sessionId === conversationId) {
      taskPendingReadyRef.current = null;
    }
    activeTaskConversationRef.current = conversationId;
    setActiveTaskConversationId(conversationId);
    setActiveThreadId(null);
    setRouteDirect('live');
    try {
      const snapshot = await openHarnessConversation(conversationId);
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
    } catch (error) {
      setTaskWorkspaceError(errorMessage(error));
    }
    await refreshTasks();
  }, [
    activeTaskConversationRef,
    refreshTasks,
    setActiveTaskConversationId,
    setActiveThreadId,
    setRestoredConversationSnapshots,
    setRouteDirect,
    setTaskWorkspaceError,
    taskPendingReadyRef,
  ]);

  const ensureTaskHarnessSession = useCallback(async (
    scopeId: string | null,
    request: SessionTargetRequest,
    reuseActiveConversation: boolean,
  ): Promise<HarnessSessionReady> => {
    if (!scopeId) throw new Error('Tasks are still loading. Try again in a moment.');
    const target = resolveSessionTarget(request, {
      conversationId: reuseActiveConversation ? activeTaskConversationId : null,
      harnessId: activeTaskSnapshot?.binding.harnessId ?? activeTaskReady?.binding.harnessId ?? null,
      selectedModelId: activeTaskSnapshot?.binding.selectedModelId
        ?? activeTaskReady?.binding.modelId
        ?? null,
    });
    if (target.kind === 'resume') {
      const cached = harnessReadyByConversation.current[target.conversationId];
      if (cached) return cached;
      return resumeManagedConversation(target.conversationId);
    }
    const pending = taskPendingReadyRef.current;
    if (pending?.binding.threadId === scopeId
      && pending.binding.harnessId === target.harnessId
      && pending.binding.modelId === target.modelId) {
      return pending;
    }
    const ready = await createHarnessSession(scopeId, target.harnessId, target.modelId);
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    taskPendingReadyRef.current = ready;
    return ready;
  }, [
    activeTaskConversationId,
    activeTaskReady,
    activeTaskSnapshot,
    harnessReadyByConversation,
    resumeManagedConversation,
    taskPendingReadyRef,
  ]);

  const submitTaskHarnessText = useCallback(async (
    text: string,
    pastedText: readonly { text: string }[],
    _displayText: string,
    ready: HarnessSessionReady,
    effort: string | null = null,
  ): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text, pastedText, _displayText, undefined, effort);
    await activateTaskConversation(ready.binding.sessionId);
  }, [activateTaskConversation]);

  const invokeTaskHarnessCommand = useCallback(async (
    conversationId: string,
    commandId: string,
    commandSlash: string,
    argumentText: string | null,
  ): Promise<void> => {
    await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
    await activateTaskConversation(conversationId);
  }, [activateTaskConversation]);

  return { ensureTaskHarnessSession, invokeTaskHarnessCommand, submitTaskHarnessText };
}
