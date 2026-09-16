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
  workspaceTabs: WorkspaceTabsState;
}

/** Hydrates the selected unloaded edit or saved Markdown tab, never a background tab. */
export function useWorkspaceFileTabHydration({
  activeRepository,
  activeThread,
  setRepositoryFlowError,
  setWorkspaceTabs,
  workspaceTabs,
}: UseWorkspaceFileTabHydrationOptions): void {
  useEffect(() => {
    const active = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId);
    if (!active) return;
    if (active.kind === 'edit' && active.content === null && !active.error) {
      const filePath = active.path;
      let cancelled = false;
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
      return () => { cancelled = true; };
    }
    if (active.kind === 'markdown' && active.path && active.metadata === null) {
      const filePath = active.path;
      const tabId = active.id;
      let cancelled = false;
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
      return () => { cancelled = true; };
    }
  }, [workspaceTabs.activeId, workspaceTabs.tabs, activeThread, activeRepository]);
}
