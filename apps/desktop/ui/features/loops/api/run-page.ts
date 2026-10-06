import { invokeFinite } from '../../../platform/tauri/client.js';
import { decodeLoopResumeReceipt, decodeLoopRunSnapshot } from '../model/run-page-decode.js';
import type { LoopResumeReceipt, LoopRunSnapshot } from '../model/run-page.js';

export async function loopRunGet(loopId: string, runId: string): Promise<LoopRunSnapshot> {
  const result = decodeLoopRunSnapshot(await invokeFinite<unknown>('loop_run_get', { loop_id: loopId, run_id: runId }));
  if (result.loop.id !== loopId || result.run.id !== runId) throw new Error('That Run is unavailable.');
  return result;
}

/** Console admission uses authenticated daemon authority, with no external grant. */
export async function loopRunResume(
  loopId: string,
  pursuitId: string,
  requestId: string,
  message: string | null,
): Promise<LoopResumeReceipt> {
  return decodeLoopResumeReceipt(await invokeFinite<unknown>('loop_run_start', {
    loop_id: loopId, resume_pursuit_id: pursuitId, request_id: requestId, message,
  }));
}

export async function loopRunStart(loopId: string, requestId: string): Promise<LoopResumeReceipt> {
  return decodeLoopResumeReceipt(await invokeFinite<unknown>('loop_run_start', {loop_id: loopId, request_id: requestId}));
}
