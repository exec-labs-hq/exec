/**
 * What the delegate model is told after asking to start background work.
 * Split from `LiveVoiceInput` so the answer stays truthful: a refused task is never reported started.
 */

import type { Admission } from './LiveCall.js';

export function taskAdmissionOutput(admission: Admission): Record<string, unknown> {
  if (admission === 'busy') {
    return { ok: false, error: 'Too many tasks are already running. Tell the person you will finish one first.' };
  }
  if (admission === 'empty') return { ok: false, error: 'There was no request to hand over.' };
  return { ok: true, status: 'started', note: 'The work is running. No spoken update is needed now; its result will be spoken when ready.' };
}
