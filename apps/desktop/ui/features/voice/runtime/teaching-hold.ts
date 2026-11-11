import type { Report } from './delegated-turn.js';

/** The part of the lesson player a spoken request needs. */
export interface TeachingPort {
  /**
   * Let the agent in this conversation, or a lesson under this grant key, teach for the request
   * being sent. A voice-written lesson also names the conversation that owns it.
   */
  begin(key: string, ownerConversationId?: string | null): Promise<void>;
  /** Resolves when nothing is being taught or spoken for the conversation. */
  settled(conversationId: string): Promise<void>;
  /** The turn is over: wind the lesson up and take the permission back. */
  finish(conversationId: string): Promise<void>;
  /** Cut only the lesson under this key short, right now. Absent in simple doubles: `finish` stands in. */
  abort?(key: string): Promise<void>;
}

/**
 * Reports in the order they were made, each only once any lesson in progress has finished.
 *
 * Why: the voice speaks what it is told. A progress note or a result said while a lesson is being
 * spoken would talk over it, so everything waits for the lesson, and a request that teaches nothing
 * waits for nothing. `flush` resolves when every held report has been sent.
 */
export function holdWhileTeaching(
  report: Report,
  teaching: Pick<TeachingPort, 'settled'>,
  conversationId: string,
): { report: Report; flush: () => Promise<void> } {
  let chain: Promise<void> = Promise.resolve();
  return {
    report: (kind, text) => {
      chain = chain.then(async () => {
        await teaching.settled(conversationId).catch(() => undefined);
        report(kind, text);
      });
    },
    flush: () => chain,
  };
}
