/**
 * The functions the desktop answers: asked here, answered later, never left hanging.
 *
 * Why: a function that belongs to the Console (switch project, open a screen) is asked over the wire and
 * answered some time later by something this process does not control. Every call is answered
 * exactly once, whether the desktop replies, the call is hung up, or the wait is abandoned.
 */

export class DesktopTools {
  private readonly waiting = new Map<string, (output: unknown) => void>();

  /** Ask the desktop. Resolves with its answer, or with a plain failure if the wait is abandoned. */
  ask(callId: string, send: () => void, signal: AbortSignal): Promise<unknown> {
    return new Promise<unknown>((resolve) => {
      this.waiting.set(callId, resolve);
      signal.addEventListener('abort', () => this.answer(callId, { ok: false, error: 'That took too long.' }), { once: true });
      send();
    });
  }

  /** The desktop's answer. An answer to nothing, or a second answer, is ignored. */
  answer(callId: string, output: unknown): void {
    const resolve = this.waiting.get(callId);
    this.waiting.delete(callId);
    resolve?.(output);
  }

  /** The call ended: everything still waiting is told so. */
  endAll(): void {
    for (const resolve of this.waiting.values()) resolve({ ok: false, error: 'The call ended.' });
    this.waiting.clear();
  }
}
