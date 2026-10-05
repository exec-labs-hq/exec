import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import { getMockWorkspace } from '../files/preview.js';
import type { OperationSnapshot } from '../operations.js';
import { waitForOperation } from './operations.js';
import { notifyArchiveRestored } from './archive-events.js';
import { ArchiveRestoreError } from './archive-errors.js';
import { removeStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';

/** Permanently remove one owned archive through a supervised native operation. */
export async function deleteArchivedWorktree(threadId: string): Promise<void> {
  if (isBrowserPreview) {
    const workspace = await getMockWorkspace();
    const thread = workspace.threads.find((candidate) => candidate.id === threadId);
    if (!thread || thread.state !== 'archived') throw new Error('Archive unavailable');
    workspace.threads = workspace.threads.filter((candidate) => candidate.id !== threadId);
    removeStoredWorkspaceTabs(threadId);
    return;
  }
  const accepted = await invokeFinite<OperationSnapshot<{ threadId: string }>>(
    'start_delete_archived_worktree',
    { thread_id: threadId },
  );
  await waitForOperation(accepted);
  removeStoredWorkspaceTabs(threadId);
}

/** Restore the existing identity and snapshot; never create a replacement tree. */
export async function restoreArchivedWorktree(threadId: string): Promise<void> {
  if (isBrowserPreview) {
    const workspace = await getMockWorkspace();
    const thread = workspace.threads.find(
      (item) => item.id === threadId && item.state === 'archived',
    );
    if (!thread || !thread.archiveCommit) throw new Error('Saved archive unavailable');
    thread.state = 'active';
    thread.archiveCommit = null;
    thread.archivedAt = null;
  } else {
    const accepted = await invokeFinite<OperationSnapshot<{ threadId: string }>>(
      'start_restore_archived_worktree',
      { thread_id: threadId },
    );
    let failureCode: string | undefined;
    try {
      await waitForOperation(accepted, (snapshot) => {
        failureCode = snapshot.terminalError?.code;
      });
    } catch {
      throw new ArchiveRestoreError(failureCode);
    }
  }
  notifyArchiveRestored('project');
}
