import { invokeFinite } from '../../../platform/tauri/client.js';

/** Continue the exact paused Run selected by the Goal board or tab. */
export const runResumeWakes = (runId: string, threadId: string): Promise<boolean> =>
  invokeFinite('run_resume_wakes', { run_id: runId, thread_id: threadId });
