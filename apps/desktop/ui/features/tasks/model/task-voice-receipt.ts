/** Owned by one prepared spoken request, never retained in a global retry pool. */
export interface TaskVoiceReceipt {
  readonly conversationId: string;
  readonly requestId: string;
  fingerprint: string | null;
  state: 'prepared' | 'sending' | 'accepted' | 'failed' | 'uncertain';
  outcome: Promise<void> | null;
}
