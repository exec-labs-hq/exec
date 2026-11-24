export interface TaskMessageBody {
  text: string;
  pastedText: readonly { text: string }[];
  displayText: string;
  effort: string | null;
}
export interface TaskSendAttempt { requestId: string; fingerprint: string; body: TaskMessageBody }

export const taskMessageFingerprint = (body: TaskMessageBody): string =>
  JSON.stringify([body.text, body.pastedText.map(item => item.text), body.displayText, body.effort]);

/** A retry keeps its request ID when the message body is unchanged. */
export function taskSendAttempt(body: TaskMessageBody, previous?: TaskSendAttempt): TaskSendAttempt {
  const fingerprint = taskMessageFingerprint(body);
  if (previous?.fingerprint === fingerprint) return previous;
  return {
    requestId: crypto.randomUUID(), fingerprint,
    body: { ...body, pastedText: body.pastedText.map(item => ({ text: item.text })) },
  };
}
