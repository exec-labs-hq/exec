import type { Report } from './delegated-turn.js';

/** The part of the lesson voice a spoken request needs. */
export interface TeachingPort {
  /** A spoken request was handed to this conversation: a lesson written in reply may be spoken. */
  begin(conversationId: string): Promise<void>;
  /** Resolves when no lesson of the conversation is being spoken. */
  settled(conversationId: string): Promise<void>;
  /** The request is over: nothing more will be written, so a lesson winds up once it has been heard. */
  finish(conversationId: string): Promise<void>;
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
