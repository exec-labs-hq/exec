import { useCallback, useRef } from 'react';
import { resolveSessionTarget, type SessionTargetRequest } from '../../conversations/public.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { invokeHarnessCommand } from '../../../platform/tauri/harness/sessions.js';
import type { TaskSessionPorts, TaskSessionReady, TaskSessionTicket } from './task-session-ports.js';
import { useTaskSessionLifetime } from './useTaskSessionLifetime.js';
import { useTaskMessageSend } from './useTaskMessageSend.js';
import { useTaskVoiceSession } from './useTaskVoiceSession.js';
import { useBotEngineChange } from './useBotEngineChange.js';
import { useTaskPurpose } from './useTaskPurpose.js';
import { useTaskReadiness } from './useTaskReadiness.js';

/** Owns personal preparation and activation while native state owns identity and delivery. */
export function useTaskHarnessSession(ports: TaskSessionPorts) {
  const capture = useTaskSessionLifetime(ports);
  const readiness = useTaskReadiness(ports);
  const engine = useBotEngineChange(ports, capture, readiness.invalidate);
  const activeTaskPurpose = useTaskPurpose(ports.userId, ports.activeTaskConversationId, ports.activeTaskPurpose);
  const prepared = useRef(new WeakMap<TaskSessionReady, TaskSessionTicket>());
  const commandTickets = useRef(new Map<string, TaskSessionTicket>());
  const prepare = useCallback((ready: TaskSessionReady, ticket: TaskSessionTicket) => {
    ticket.assertCurrent();
    // Each preparation crosses independent composer awaits, even when native readiness is cached.
    const submissionReady = { ...ready };
    const currentEngine = readiness.capture(ready.binding.sessionId);
    const assertCurrent = (): void => {
      ticket.assertCurrent();
      if (!currentEngine()) throw new Error("This bot's agent changed. Try sending again. Your draft was kept.");
    };
    const owned = { ...ticket, assertCurrent, current: () => ticket.current() && currentEngine(), engine: {
      expectedHarnessId: ready.binding.harnessId, expectedModelId: ready.binding.modelId,
      expectedBindingGeneration: ready.binding.bindingGeneration,
    } };
    prepared.current.set(submissionReady, { ...owned, ...(ticket.background ? {
      voiceReceipt: { conversationId: ready.binding.sessionId, requestId: ticket.deliveryId ?? crypto.randomUUID(),
        fingerprint: null, state: 'prepared' as const, outcome: null },
    } : {}) });
    if (!ticket.background) {
      commandTickets.current.clear();
      commandTickets.current.set(ready.binding.sessionId, owned);
    }
    return submissionReady;
  }, [readiness]);
  const activate = useCallback(async (conversationId: string, ticket: TaskSessionTicket, notice?: string) => {
    ticket.assertCurrent();
    const snapshot = await openHarnessConversation(conversationId);
    ticket.assertCurrent();
    await ports.refreshTasks(ticket.current);
    ticket.assertCurrent();
    ports.setRestoredConversationSnapshots(current => ({ ...current, [snapshot.binding.id]: snapshot }));
    ports.activeTaskConversationRef.current = conversationId;
    ports.setActiveTaskConversationId(conversationId);
    ports.setActiveThreadId(null);
    if (notice) ports.setTaskWorkspaceError(notice);
    ports.setRouteDirect('live');
  }, [ports]);
  const accepted = useCallback((conversationId: string) => {
    commandTickets.current.delete(conversationId);
  }, []);
  const ticketFor = useCallback((ready: TaskSessionReady) => {
    const ticket = prepared.current.get(ready);
    if (!ticket) throw Object.assign(new Error('This chat is no longer open. Your draft was kept.'), { name: 'cancelled' });
    return ticket;
  }, []);
  const submitTaskHarnessText = useTaskMessageSend(ports, ticketFor, activate, accepted);
  const ensureVoiceTaskSession = useTaskVoiceSession(ports, capture, prepare, engine.isChanging, readiness);

  const ensureTaskHarnessSession = useCallback(async (
    request: SessionTargetRequest, reuseActiveConversation: boolean,
  ): Promise<TaskSessionReady> => {
    const ticket = capture();
    ticket.assertCurrent();
    if (engine.isChanging(request.conversationId)) throw new Error("This bot's agent is changing. Try again when it finishes.");
    const target = resolveSessionTarget(request, {
      conversationId: reuseActiveConversation ? ports.activeTaskConversationId : null,
      harnessId: ports.activeTaskSnapshot?.binding.harnessId ?? ports.activeTaskReady?.binding.harnessId ?? null,
      selectedModelId: ports.activeTaskSnapshot?.binding.selectedModelId ?? ports.activeTaskReady?.binding.modelId ?? null,
    });
    if (reuseActiveConversation && request.conversationId && target.kind === 'create' && activeTaskPurpose === undefined) {
      throw new Error('This chat is still loading. Try again in a moment. Your draft was kept.');
    }
    if (reuseActiveConversation && request.conversationId && target.kind === 'create' && activeTaskPurpose === 'personal') {
      throw new Error("This bot's agent changed. Choose its agent again before sending. Your draft was kept.");
    }
    if (target.kind === 'resume') {
      const ready = readiness.cached(target.conversationId)
        ?? await readiness.resume(target.conversationId, ticket, false);
      return prepare(ready, ticket);
    }
    // Every chat belongs to a bot. A request that names none has nowhere to go.
    throw new Error('Choose a bot to send this to, or create one first. Your draft was kept.');
  }, [capture, ports, prepare, engine.isChanging, activeTaskPurpose, readiness]);

  const invokeTaskHarnessCommand = useCallback(async (
    conversationId: string, commandId: string, commandSlash: string, argumentText: string | null,
  ): Promise<void> => {
    const ticket = commandTickets.current.get(conversationId) ?? capture();
    ticket.assertCurrent();
    await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText, ticket.engine);
    ticket.assertCurrent();
    await activate(conversationId, ticket);
    commandTickets.current.delete(conversationId);
  }, [activate, capture]);

  return { ensureTaskHarnessSession, ensureVoiceTaskSession, invokeTaskHarnessCommand, submitTaskHarnessText, changeTaskEngine: engine.change, activeTaskPurpose };
}
