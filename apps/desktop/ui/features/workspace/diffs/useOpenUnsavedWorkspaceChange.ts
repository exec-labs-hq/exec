import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { openDiffTab, updateDiffTab } from '../../../entities/workspace-tab/model/diff-tabs.js';
import { activateTab, type UnsavedWorkspaceChange, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { DiffWorkspaceTab, EditWorkspaceTab, MarkdownWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

interface UseOpenUnsavedWorkspaceChangeOptions {
  activeThread: Pick<Thread, 'worktreePath'> | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Builds a diff from a loaded editor tab without touching the filesystem. */
export function openUnsavedWorkspaceChange(
  state: WorkspaceTabsState,
  change: UnsavedWorkspaceChange,
  worktreePath: string,
): WorkspaceTabsState {
  const source = state.tabs.find((tab): tab is EditWorkspaceTab | DiffWorkspaceTab | MarkdownWorkspaceTab =>
    (tab.kind === 'edit' || tab.kind === 'diff' || tab.kind === 'markdown') && tab.id === change.tabId,
  );
  if (!source || source.content === null) return activateTab(state, change.tabId);
  const next = openDiffTab(state, {
    name: change.title,
    path: change.absolutePath,
    relPath: change.path,
    worktreePath,
  });
  return updateDiffTab(next, change.absolutePath, {
    original: source.savedContent ?? '',
    content: source.content,
    savedContent: source.savedContent ?? '',
    language: source.kind === 'markdown' ? source.metadata?.language ?? 'markdown' : source.language,
    dirty: true,
    error: null,
    hasErrors: source.kind === 'markdown' ? false : source.hasErrors,
    mode: 'diff',
  });
}

/** Opens an unsaved right-panel change as a local diff snapshot. */
export function useOpenUnsavedWorkspaceChange({
  activeThread,
  setRouteDirect,
  setWorkspaceTabs,
}: UseOpenUnsavedWorkspaceChangeOptions): {
  openUnsavedWorkspaceChange: (change: UnsavedWorkspaceChange) => void;
} {
  const openChange = useCallback((change: UnsavedWorkspaceChange): void => {
    setWorkspaceTabs((current) => openUnsavedWorkspaceChange(
      current,
      change,
      activeThread?.worktreePath ?? '',
    ));
    setRouteDirect('live');
  }, [activeThread, setRouteDirect, setWorkspaceTabs]);

  return { openUnsavedWorkspaceChange: openChange };
}
