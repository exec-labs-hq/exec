import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { updateEditTab } from '../../../entities/workspace-tab/model/file-tabs.js';
import { updateMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { getFileMetadata, readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

interface UseWorkspaceFileTabHydrationOptions {
  activeRepository: Repository | null;
  activeThread: Thread | null;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceSplit?: { readonly tabId: string } | null;
  workspaceTabs: WorkspaceTabsState;
}

/** Hydrates visible unloaded edit or saved Markdown tabs, never hidden background tabs. */
export function useWorkspaceFileTabHydration({
  activeRepository,
  activeThread,
  setRepositoryFlowError,
  setWorkspaceTabs,
  workspaceSplit = null,
  workspaceTabs,
}: UseWorkspaceFileTabHydrationOptions): void {
  const splitTabId = workspaceSplit?.tabId ?? null;
  useEffect(() => {
    const visibleIds = splitTabId && splitTabId !== workspaceTabs.activeId
      ? [workspaceTabs.activeId, splitTabId]
      : [workspaceTabs.activeId];
    let cancelled = false;
    for (const visibleId of visibleIds) {
      const target = workspaceTabs.tabs.find((tab) => tab.id === visibleId);
      if (!target) continue;
      if (target.kind === 'edit' && target.content === null && !target.error) {
        const filePath = target.path;
        void getFileMetadata(filePath)
          .then(async (metadata) => {
            if (cancelled) return;
            if (metadata.mode !== 'editable') {
              setWorkspaceTabs((current) => updateEditTab(current, filePath, {
                metadata,
                language: metadata.language,
                readOnly: true,
                dirty: false,
                error: null,
              }));
              return;
            }
            const loaded = await readWorkspaceFile(filePath);
            if (cancelled) return;
            setWorkspaceTabs((current) => updateEditTab(current, filePath, {
              content: loaded.content,
              savedContent: loaded.content,
              language: loaded.language,
              readOnly: false,
              metadata,
              dirty: false,
              error: null,
            }));
          })
          .catch((error: unknown) => {
            if (cancelled) return;
            setWorkspaceTabs((current) => updateEditTab(current, filePath, {
              error: errorMessage(error),
            }));
          });
        continue;
      }
      if (target.kind === 'markdown' && target.path && target.metadata === null) {
        const filePath = target.path;
        const tabId = target.id;
        void getFileMetadata(filePath)
          .then(async (metadata) => {
            if (cancelled) return;
            const loaded = await readWorkspaceFile(filePath);
            if (cancelled) return;
            setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
              content: loaded.content,
              savedContent: loaded.content,
              metadata,
            }));
          })
          .catch((error: unknown) => {
            if (!cancelled) setRepositoryFlowError(errorMessage(error));
          });
      }
    }
    return () => { cancelled = true; };
  }, [workspaceTabs.activeId, splitTabId, workspaceTabs.tabs, activeThread, activeRepository]);
}
