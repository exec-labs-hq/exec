import { invokeFinite } from '../../../platform/tauri/client.js';

/** Dismiss a completed delegation run from the active-work list. */
export const orchestrationAcknowledgeRun = (
  runId: string,
  threadId: string,
): Promise<boolean> =>
  invokeFinite('orchestration_acknowledge_run', { run_id: runId, thread_id: threadId });

/**
 * Approve another batch of autonomous progress on a paused run.
 *
 * A run pauses itself after a fixed number of machine-initiated turns. This
 * is the only thing that clears that pause: it never expires on its own,
 * because the point is that a person sees what the last batch produced.
 */
export const orchestrationResumeWakes = (
  runId: string,
  threadId: string,
): Promise<boolean> =>
  invokeFinite('orchestration_resume_wakes', { run_id: runId, thread_id: threadId });
