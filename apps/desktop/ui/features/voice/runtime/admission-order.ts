import type { VoiceAdmission } from './voice-admission-contract.js';

/** The longest one request may hold the others back, if its text is never sent. */
export const ADMISSION_HOLD_MS = 30_000;

/**
 * Runs admissions one at a time, from preparing the conversation until its text has been sent.
 *
 * Why: two requests spoken back to back would otherwise prepare their conversations together and
 * can land in the same new Task. The turn itself is not held, only the short hand-over. The hold
 * is released when the text has been sent or failed, when preparing fails, and in any case after
 * `holdMs`, so a request that is never sent cannot block the ones behind it.
 */
export function inOrder(
  admit: (text: string, note?: string) => Promise<VoiceAdmission>, holdMs?: number,
): (text: string, note?: string) => Promise<VoiceAdmission>;
export function inOrder<Args extends unknown[]>(
  admit: (...args: Args) => Promise<VoiceAdmission>, holdMs?: number,
): (...args: Args) => Promise<VoiceAdmission>;
export function inOrder<Args extends unknown[]>(
  admit: (...args: Args) => Promise<VoiceAdmission>,
  holdMs: number = ADMISSION_HOLD_MS,
): (...args: Args) => Promise<VoiceAdmission> {
  let tail: Promise<void> = Promise.resolve();
  return async (...args) => {
    const before = tail;
    let release: () => void = () => undefined;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await before;
    const timer = setTimeout(release, holdMs);
    const done = (): void => { clearTimeout(timer); release(); };
    try {
      const admission = await admit(...args);
      return {
        ...admission,
        submit: () => admission.submit().finally(done),
      };
    } catch (reason) {
      done();
      throw reason;
    }
  };
}
