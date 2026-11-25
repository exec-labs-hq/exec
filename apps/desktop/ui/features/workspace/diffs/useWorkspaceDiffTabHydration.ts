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
  workspaceSplit?: { readonly tabId: string } | null;
  workspaceTabs: WorkspaceTabsState;
}

/** Hydrates visible unloaded committed diffs, cancelling when context changes. */
export function useWorkspaceDiffTabHydration({
  activeRepository,
  activeThread,
  setWorkspaceTabs,
  workspaceSplit = null,
  workspaceTabs,
}: UseWorkspaceDiffTabHydrationOptions): void {
  const splitTabId = workspaceSplit?.tabId ?? null;
  useEffect(() => {
    if (!activeThread) return;
    const visibleIds = splitTabId && splitTabId !== workspaceTabs.activeId
      ? [workspaceTabs.activeId, splitTabId]
      : [workspaceTabs.activeId];
    let cancelled = false;
    for (const visibleId of visibleIds) {
      const target = workspaceTabs.tabs.find((tab) => tab.id === visibleId);
      if (!target || target.kind !== 'diff' || target.content !== null || target.error) continue;
      const filePath = target.path;
      const relPath = target.relPath;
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
    }
    return () => { cancelled = true; };
  }, [workspaceTabs.activeId, splitTabId, workspaceTabs.tabs, activeThread, activeRepository]);
}
