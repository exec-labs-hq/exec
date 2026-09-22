import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { FileNode } from '../../../entities/workspace/model/files.js';
import { openEditTab, updateEditTab } from '../../../entities/workspace-tab/model/file-tabs.js';
import { openMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import { activateTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { getFileMetadata, readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { resolveWorkspaceFileLink as resolveWorkspaceFileLinkEntry } from '../../../platform/tauri/files/entries.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

type WorkspaceSplitSide = 'left' | 'right';

type PendingWorkspaceSplitFile = {
  path: string;
  side: WorkspaceSplitSide;
};

interface UseOpenWorkspaceFileOptions {
  activeThread: { id: string } | null;
  activeThreadIdRef: { current: string | null };
  setPendingWorkspaceSplitFile: Dispatch<SetStateAction<PendingWorkspaceSplitFile | null>>;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Opens a workspace file through its metadata and content contracts. */
export function useOpenWorkspaceFile({
  activeThread,
  activeThreadIdRef,
  setPendingWorkspaceSplitFile,
  setRepositoryFlowError,
  setRouteDirect,
  setWorkspaceTabs,
  workspaceTabs,
}: UseOpenWorkspaceFileOptions): {
  openWorkspaceFile: (file: FileNode, options?: { split?: WorkspaceSplitSide }) => void;
  resolveWorkspaceFileLink: (relativePath: string) => Promise<FileNode | null>;
} {
  const openWorkspaceFile = useCallback((file: FileNode, options: { split?: WorkspaceSplitSide } = {}): void => {
    // Always assign, so an earlier request that never produced a tab cannot
    // capture the tab of a later plain open.
    setPendingWorkspaceSplitFile(options.split ? { path: file.path, side: options.split } : null);
    const existing = workspaceTabs.tabs.find(
      (tab) => (tab.kind === 'edit' || tab.kind === 'markdown') && tab.path === file.path,
    );
    if (existing) {
      setWorkspaceTabs((current) => activateTab(current, existing.id));
      setRouteDirect('live');
      return;
    }
    const isMarkdown = /\.md$/i.test(file.name);
    if (isMarkdown) {
      const threadId = activeThread?.id;
      if (!threadId) {
        setPendingWorkspaceSplitFile(null);
        return;
      }
      setRouteDirect('live');
      void getFileMetadata(file.path)
        .then(async (metadata) => {
          if (metadata.mode !== 'editable') {
            setWorkspaceTabs((current) => openEditTab(current, file));
            setWorkspaceTabs((current) => updateEditTab(current, file.path, {
              metadata,
              language: metadata.language,
              readOnly: true,
              dirty: false,
              error: null,
            }));
            return;
          }
          const loaded = await readWorkspaceFile(file.path);
          if (threadId !== activeThreadIdRef.current) return;
          setWorkspaceTabs((current) => openMarkdownTab(current, {
            path: file.path,
            threadId,
            name: file.name,
            content: loaded.content,
            metadata,
          }));
        })
        .catch((error: unknown) => {
          setPendingWorkspaceSplitFile(null);
          setRepositoryFlowError(errorMessage(error));
        });
      return;
    }
    setWorkspaceTabs((current) => openEditTab(current, file));
    setRouteDirect('live');
    void getFileMetadata(file.path)
      .then(async (metadata) => {
        if (metadata.mode !== 'editable') {
          setWorkspaceTabs((current) => updateEditTab(current, file.path, {
            metadata,
            language: metadata.language,
            readOnly: true,
            dirty: false,
            error: null,
          }));
          return;
        }
        const loaded = await readWorkspaceFile(file.path);
        setWorkspaceTabs((current) => updateEditTab(current, file.path, {
          content: loaded.content,
          savedContent: loaded.content,
          language: loaded.language,
          readOnly: false,
          metadata,
          dirty: false,
          error: null,
        }));
      })
      .catch((error: unknown) => setWorkspaceTabs((current) => updateEditTab(current, file.path, {
        error: errorMessage(error),
      })));
  }, [
    activeThread,
    activeThreadIdRef,
    setPendingWorkspaceSplitFile,
    setRepositoryFlowError,
    setRouteDirect,
    setWorkspaceTabs,
    workspaceTabs,
  ]);

  const resolveWorkspaceFileLink = useCallback(async (relativePath: string): Promise<FileNode | null> => {
    const threadId = activeThread?.id;
    if (!threadId) return null;
    const file = await resolveWorkspaceFileLinkEntry(threadId, relativePath);
    return activeThreadIdRef.current === threadId ? file : null;
  }, [activeThread?.id, activeThreadIdRef]);

  return { openWorkspaceFile, resolveWorkspaceFileLink };
}
