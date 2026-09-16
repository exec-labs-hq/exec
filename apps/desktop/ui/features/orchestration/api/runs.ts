import { invokeFinite } from '../../../platform/tauri/client.js';

/** Dismiss a completed delegation run from the active-work list. */
export const orchestrationAcknowledgeRun = (
  runId: string,
  threadId: string,
): Promise<boolean> =>
  invokeFinite('orchestration_acknowledge_run', { run_id: runId, thread_id: threadId });
