/**
 * What the delegate model is told after asking to start background work.
 * Split from `LiveVoiceInput` so the answer stays truthful: a refused task is never reported started.
 */

import type { Admission } from './LiveCall.js';

const SILENT_CONTINUATION = Symbol('silentContinuation');

export function markSilentContinuation<T extends object>(target: T): T {
  Object.defineProperty(target, SILENT_CONTINUATION, { value: true });
  return target;
}

export function reservesDelegateVoice(payload: unknown): boolean {
  return typeof payload !== 'object' || payload === null || !(SILENT_CONTINUATION in payload);
}

export function taskAdmissionOutput(admission: Admission): Record<string, unknown> {
  if (admission === 'busy') {
    return { ok: false, error: 'Too many tasks are already running. Tell the person you will finish one first.' };
  }
  if (admission === 'empty') return { ok: false, error: 'There was no request to hand over.' };
  const output: Record<string, unknown> = {
    ok: true,
    status: 'started',
    note: 'The work is running. No spoken update is needed now; its result will be spoken when ready.',
  };
  if (admission === 'duplicate') return markSilentContinuation(output);
  // Only fresh admission gets a reply: retries must neither repeat it nor reserve another turn.
  return {
    ...output,
    acknowledge: true,
    note: 'Give one brief, natural acknowledgement that you are working on it, then wait for the result. Do not claim completion or repeat the acknowledgement.',
  };
}
