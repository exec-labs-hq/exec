export interface TaskMessageBody {
  text: string;
  pastedText: readonly { text: string }[];
  displayText: string;
  effort: string | null;
}
export interface TaskSendAttempt { requestId: string; fingerprint: string; body: TaskMessageBody }

export const taskMessageFingerprint = (body: TaskMessageBody): string =>
  JSON.stringify([body.text, body.pastedText.map(item => item.text), body.displayText, body.effort]);

/** A Home retry stays immutable; a changed live instruction is a distinct deliberate action. */
export function taskSendAttempt(body: TaskMessageBody, previous?: TaskSendAttempt, newLiveMessage = false): TaskSendAttempt {
  const fingerprint = taskMessageFingerprint(body);
  if (previous) {
    if (previous.fingerprint === fingerprint) return previous;
    if (!newLiveMessage) {
      throw Object.assign(new Error('This message changed. Check the chat before starting a new request.'), {
        code: 'send_request_conflict', retryable: false,
      });
    }
  }
  return {
    requestId: crypto.randomUUID(), fingerprint,
    body: { ...body, pastedText: body.pastedText.map(item => ({ text: item.text })) },
  };
}
