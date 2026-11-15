import type { Report } from './delegated-turn.js';

/** The part of the lesson voice a spoken request needs. */
export interface TeachingPort {
  /** A spoken request (`requestId`) was handed to `conversationId`. */
  begin(conversationId: string, requestId: string): Promise<void>;
  /** Authorizes lessons authored by `turnId` during `requestId`. */
  allowTurn?(conversationId: string, requestId: string, turnId: string): void;
  /** Notes that `requestId` produced a `<lesson>`, so `settled` waits boundedly for it to mount. */
  expectLesson?(conversationId: string, requestId: string): void;
  /** Winds up lessons of `turnId` once its turn ends so nothing further is awaited. */
  closeTurn?(conversationId: string, turnId: string): void;
  /** Resolves when no lesson of the conversation is being spoken. */
  settled(conversationId: string): Promise<void>;
  /** Releases `requestId` once its reports have been flushed. */
  finish(conversationId: string, requestId: string): Promise<void>;
}

/** Bounded wait for the Console to open a lesson's conversation (well below the 45s IPC watchdog). */
export const LESSON_OPEN_WAIT_MS = 5_000;

export async function waitForLessonOpen(
  open: () => void | Promise<unknown>,
  timeoutMs: number = LESSON_OPEN_WAIT_MS,
): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, timeoutMs);
  try {
    await Promise.race([Promise.resolve().then(open).then(() => undefined, () => undefined), promise]);
  } finally {
    clearTimeout(timer);
  }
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
