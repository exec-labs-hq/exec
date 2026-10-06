import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { wireRecord } from '../../../platform/tauri/wire.js';
import { decodeLoopRunPage, type LoopRunPage } from '../model/loop-run.js';

export const LOOP_RUN_PAGE_LIMIT = 50;

/** Loop detail owns only the run history portion of the current response. */
export async function loopGet(loopId: string, runCursor?: string): Promise<{ runs: LoopRunPage }> {
  if (isBrowserPreview) throw new Error('Loop data is unavailable in the browser preview.');
  const value = await invokeFinite<unknown>('loop_get', {
    loop_id: loopId,
    run_cursor: runCursor ?? null,
    run_limit: LOOP_RUN_PAGE_LIMIT,
  });
  const detail = wireRecord(value, 'Loop detail');
  return { runs: decodeLoopRunPage(detail.runs) };
}
