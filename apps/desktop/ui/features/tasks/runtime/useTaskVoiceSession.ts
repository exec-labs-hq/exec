import { useCallback, useRef } from 'react';
import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { createHarnessSession, resumeHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import type { TaskSessionPorts, TaskSessionReady, TaskSessionTicket } from './task-session-ports.js';
import type { TaskReadiness } from './useTaskReadiness.js';

type Capture = (background?: boolean) => TaskSessionTicket;
type Prepare = (ready: TaskSessionReady, ticket: TaskSessionTicket, liveMessage?: boolean) => TaskSessionReady;

/** Shares only in-flight native creation. The selection's UUID owns retry identity after settlement. */
export function useTaskVoiceSession(ports: TaskSessionPorts, capture: Capture, prepare: Prepare, isEngineChanging: (id: string | null) => boolean = () => false, readiness?: TaskReadiness) {
  const owner = useRef({ userId: ports.userId, pending: new Map<string, Promise<TaskSessionReady>>() });
  if (owner.current.userId !== ports.userId) owner.current = { userId: ports.userId, pending: new Map() };
  const pending = owner.current.pending;
  return useCallback(async (
    scopeId: string | null, request: SessionTargetRequest, creationRequestId: string, deliveryId: string,
  ): Promise<TaskSessionReady> => {
    const ticket = { ...capture(true), background: true, deliveryId };
    ticket.assertCurrent();
    if (!scopeId) throw new Error('Bots are still loading. Try again in a moment.');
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
      return prepare(ready, ticket, true);
    }
    const key = JSON.stringify([ports.userId, creationRequestId, scopeId, request.harnessId, request.modelId]);
    let creating = pending.get(key);
    if (!creating) {
      if (pending.size >= 32) throw new Error('Too many requests are starting. Try again in a moment.');
      const start = createHarnessSession(scopeId, request.harnessId, request.modelId, undefined, {
        purpose: 'personal', requestId: creationRequestId,
      });
      creating = start.finally(() => { pending.delete(key); });
      pending.set(key, creating);
    }
    const ready = await creating;
    ticket.assertCurrent();
    ports.harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    return prepare(ready, ticket);
  }, [ports, capture, prepare, pending, isEngineChanging, readiness]);
}
