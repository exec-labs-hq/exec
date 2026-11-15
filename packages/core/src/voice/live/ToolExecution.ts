/** One bounded function execution. Cancellation settles even when the runner ignores its signal. */
import type { ToolInvocation, ToolRunner } from './ToolCalls.js';
import { failureOutput, isRecord } from './toolArguments.js';
import { boundedOutput } from './toolOutput.js';
import { markSilentContinuation, reservesDelegateVoice } from './taskAdmission.js';

type Result = { output: string; ok: boolean };
const CANCELLED = Symbol('cancelled');

export class ToolExecution {
  private readonly controller = new AbortController();
  private cancelled = false;

  cancel(): void {
    this.cancelled = true;
    this.controller.abort();
  }

  async run(
    runner: ToolRunner['run'], call: ToolInvocation | null, failure: string | null,
    parent: AbortSignal, timeoutMs: number,
  ): Promise<Result | null> {
    if (this.cancelled || parent.aborted) return null;
    if (call === null) return { output: failureOutput(failure ?? 'That did not work.'), ok: false };
    const signal = AbortSignal.any([parent, this.controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort!: () => void;
    const interrupted = new Promise<'expired' | typeof CANCELLED>(resolve => {
      onAbort = () => resolve(CANCELLED);
      signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => { resolve('expired'); this.controller.abort(); }, timeoutMs);
    });
    try {
      const result = await Promise.race([runner(call, signal), interrupted]);
      if (this.cancelled || parent.aborted || result === CANCELLED) return null;
      if (result === 'expired') return { output: failureOutput('That took too long.'), ok: false };
      const payload = result ?? { ok: true };
      const ok = !isRecord(payload) || payload.ok !== false;
      const outcome: Result = { output: boundedOutput(payload, ok), ok };
      return reservesDelegateVoice(payload) ? outcome : markSilentContinuation(outcome);
    } catch {
      // Provider output never contains a runner's raw exception or local paths.
      return this.cancelled || parent.aborted ? null : { output: failureOutput('That did not work.'), ok: false };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}
