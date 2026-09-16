import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { updateDiffTab } from '../../../entities/workspace-tab/model/diff-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { getGitFileAtHead } from '../../../platform/tauri/git/workspace.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

interface UseWorkspaceDiffTabHydrationOptions {
  activeRepository: Repository | null;
  activeThread: Thread | null;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Hydrates the selected unloaded committed diff, cancelling when its context changes. */
export function useWorkspaceDiffTabHydration({
  activeRepository,
  activeThread,
  setWorkspaceTabs,
  workspaceTabs,
}: UseWorkspaceDiffTabHydrationOptions): void {
  useEffect(() => {
    const active = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId);
    if (!active) return;
    if (active.kind !== 'diff' || active.content !== null || active.error || !activeThread) return;
    const filePath = active.path;
    const relPath = active.relPath;
    let cancelled = false;
    const modified = readWorkspaceFile(filePath);
    const original = activeRepository
      ? getGitFileAtHead(activeThread.worktreePath, relPath)
      : Promise.resolve('');
    void Promise.all([original, modified])
      .then(([orig, loaded]) => {
        if (cancelled) return;
        setWorkspaceTabs((current) => updateDiffTab(current, filePath, {
          original: orig ?? '',
          content: loaded.content,
          savedContent: loaded.content,
          language: loaded.language,
          dirty: false,
          error: null,
        }));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setWorkspaceTabs((current) => updateDiffTab(current, filePath, {
          error: errorMessage(error),
        }));
      });
    return () => { cancelled = true; };
  }, [workspaceTabs.activeId, workspaceTabs.tabs, activeThread, activeRepository]);
}
