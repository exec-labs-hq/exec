import type { RunView } from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

/** The run for one worktree, or null when it has no active delegation. */
export const orchestrationGetThread = (threadId: string): Promise<RunView | null> =>
  isBrowserPreview
    ? Promise.resolve(null)
    : invokeFinite('orchestration_get_thread', { thread_id: threadId });

/** Every worktree with active or unacknowledged delegation, for the sidebar. */
export const orchestrationListActive = (): Promise<RunView[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('orchestration_list_active');

/** The coding agents each worktree has used, including threads without a live run. */
export const orchestrationThreadAgents = (): Promise<Array<{ threadId: string; harnessIds: string[] }>> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('orchestration_thread_agents');
