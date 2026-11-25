import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export const WORKTREE_CLEANUP_INTERVALS = [15, 30, 60, 90] as const;
export type WorktreeCleanupDays = (typeof WORKTREE_CLEANUP_INTERVALS)[number] | null;

let previewDays: WorktreeCleanupDays = null;
let pendingSave: Promise<WorktreeCleanupDays> | undefined;

export async function getWorktreeCleanup(): Promise<WorktreeCleanupDays> {
  if (isBrowserPreview) return previewDays;
  // Settings can reopen while the previous row's write is still settling.
  await pendingSave?.catch(() => undefined);
  return invokeFinite('storage_worktree_cleanup');
}

export async function setWorktreeCleanup(days: WorktreeCleanupDays): Promise<WorktreeCleanupDays> {
  if (isBrowserPreview) {
    previewDays = days;
    return days;
  }
  const save = invokeFinite<WorktreeCleanupDays>('storage_set_worktree_cleanup', { days });
  pendingSave = save;
  try {
    return await save;
  } finally {
    if (pendingSave === save) pendingSave = undefined;
  }
}
