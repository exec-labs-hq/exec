import { useCallback, useRef } from 'react';
import { sendHarnessText } from '../../../platform/tauri/harness/sessions.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import { taskMessageFingerprint, taskSendAttempt, type TaskSendAttempt } from '../model/task-send-attempt.js';
import type { TaskSessionPorts, TaskSessionReady, TaskSessionTicket } from './task-session-ports.js';
import { sendTaskVoiceMessage } from './send-task-voice-message.js';

const RECOVERY = 'Your message is saved. Check this chat before sending it again.';

/** The canonical native item/turn supplies delivery proof; the UI only retains retry identity. */
export function useTaskMessageSend(
  ports: TaskSessionPorts,
  ticketFor: (ready: TaskSessionReady) => TaskSessionTicket,
  activate: (conversationId: string, ticket: TaskSessionTicket, notice?: string) => Promise<void>,
  accepted: (ready: TaskSessionReady, homeOperation: boolean) => void,
) {
  const pending = useRef(new Map<string, TaskSendAttempt>());
  const attempts = pending.current;
  return useCallback(async (
    text: string, pastedText: readonly { text: string }[], displayText: string,
    ready: TaskSessionReady, effort: string | null = null,
  ): Promise<void> => {
    const ticket = ticketFor(ready);
    ticket.assertCurrent();
    const conversationId = ready.binding.sessionId;
    const body = { text, pastedText, displayText, effort };
    if (ticket.background) {
      if (!ticket.voiceReceipt || ticket.voiceReceipt.conversationId !== conversationId) {
        throw new Error('This spoken request is no longer available.');
      }
      return sendTaskVoiceMessage(ticket.voiceReceipt, body, ticket, ports.refreshTasks);
    }
    const homeKey = JSON.stringify([ports.userId, conversationId, 'home']);
    const home = attempts.get(homeKey);
    const homeOperation = !ticket.liveMessage || home?.fingerprint === taskMessageFingerprint(body);
    const requestKey = homeOperation ? homeKey : JSON.stringify([ports.userId, conversationId, 'live']);
    let attempt: TaskSendAttempt;
    try {
      attempt = taskSendAttempt(body, attempts.get(requestKey), !homeOperation);
    } catch (error) {
      ports.setTaskWorkspaceError('This message changed. Check the chat before starting a new request.');
      throw error;
    }
    attempts.set(requestKey, attempt);
    try {
      const body = attempt.body;
      await sendHarnessText(conversationId, body.text, body.pastedText, body.displayText, undefined, body.effort, { requestId: attempt.requestId, ...ticket.engine });
      ticket.assertCurrent();
      await activate(conversationId, ticket);
      ticket.assertCurrent();
      attempts.delete(requestKey);
      accepted(ready, homeOperation);
    } catch (error) {
      ticket.assertCurrent();
      if (isServiceError(error) && error.code === 'send_delivery_unconfirmed') {
        await activate(conversationId, ticket, RECOVERY);
      }
      throw error;
    }
  }, [accepted, activate, attempts, ports, ticketFor]);
}
