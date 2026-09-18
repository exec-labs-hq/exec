/** A large clipboard paste stored by native code in private conversation storage. */
export interface PastedTextAttachmentInput {
  text: string;
}

/** Safe, payload-free persistence failure reported for visible turn recovery. */
export interface HarnessPersistenceFailure {
  conversationId: string;
  execTurnId: string | null;
  category: string;
  scope: 'turn' | 'session' | 'global';
}

/** Payload-free health of the local transcript writer. */
export type HarnessStorageHealthState = 'healthy' | 'degraded' | 'stalled';
