import { isServiceError } from '../../../platform/tauri/client.js';
import { sendHarnessText } from '../../../platform/tauri/harness/sessions.js';
import { taskMessageFingerprint, type TaskMessageBody } from '../model/task-send-attempt.js';
import type { TaskVoiceReceipt } from '../model/task-voice-receipt.js';
import type { TaskSessionTicket } from './task-session-ports.js';

/** One admission owns one native send and outcome, including uncertain delivery. No automatic replay. */
export function sendTaskVoiceMessage(
  receipt: TaskVoiceReceipt, body: TaskMessageBody, ticket: TaskSessionTicket,
  refreshTasks: (isCurrent?: () => boolean) => Promise<void>,
): Promise<void> {
  ticket.assertCurrent();
  const fingerprint = taskMessageFingerprint(body);
  if (receipt.fingerprint !== null && receipt.fingerprint !== fingerprint) {
    return Promise.reject(Object.assign(new Error('This spoken request changed. Start a new request to send it.'), {
      code: 'send_request_conflict', retryable: false,
    }));
  }
  if (receipt.outcome) return receipt.outcome;
  receipt.fingerprint = fingerprint;
  receipt.state = 'sending';
  const pasted = body.pastedText.map(item => ({ text: item.text }));
  receipt.outcome = (async () => {
    try {
      await sendHarnessText(receipt.conversationId, body.text, pasted, body.displayText, undefined, body.effort, {
        requestId: receipt.requestId,
        ...ticket.engine,
      });
      receipt.state = 'accepted';
    } catch (error) {
      receipt.state = isServiceError(error) && error.code === 'send_delivery_unconfirmed' ? 'uncertain' : 'failed';
      ticket.assertCurrent();
      throw error;
    }
    ticket.assertCurrent();
    await refreshTasks(ticket.current).catch(() => undefined);
    ticket.assertCurrent();
  })();
  return receipt.outcome;
}
