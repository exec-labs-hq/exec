import { useCallback } from 'react';
import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { resumeHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import type { TaskSessionPorts, TaskSessionReady, TaskSessionTicket } from './task-session-ports.js';
import type { TaskReadiness } from './useTaskReadiness.js';

type Capture = (background?: boolean) => TaskSessionTicket;
type Prepare = (ready: TaskSessionReady, ticket: TaskSessionTicket) => TaskSessionReady;

/** Prepares a spoken message for an existing bot. A bot is never created from a call. */
export function useTaskVoiceSession(ports: TaskSessionPorts, capture: Capture, prepare: Prepare, isEngineChanging: (id: string | null) => boolean = () => false, readiness?: TaskReadiness) {
  return useCallback(async (
    request: SessionTargetRequest, deliveryId: string,
  ): Promise<TaskSessionReady> => {
    const ticket = { ...capture(true), background: true, deliveryId };
    ticket.assertCurrent();
    if (isEngineChanging(request.conversationId)) throw new Error("This bot's agent is changing. Try again when it finishes.");
    if (request.conversationId) {
      // The caller resolved native ownership and exact binding; never apply foreground target rules.
      const ready = readiness ? readiness.cached(request.conversationId) ?? await readiness.resume(request.conversationId, ticket, true)
        : ports.harnessReadyByConversation.current[request.conversationId] ?? await resumeHarnessSession(request.conversationId);
      ticket.assertCurrent();
      const modelMismatch = request.modelId !== null && ready.binding.modelId !== null
        && ready.binding.modelId !== request.modelId;
      if (ready.binding.sessionId !== request.conversationId || ready.binding.harnessId !== request.harnessId || modelMismatch) {
        throw new Error('That bot uses a different agent. Select it again before sending.');
      }
      ports.harnessReadyByConversation.current[ready.binding.sessionId] = ready;
      return prepare(ready, ticket);
    }
    throw new Error('Choose a bot on the call first, or create one.');
  }, [ports, capture, prepare, isEngineChanging, readiness]);
}
