import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { openDiffTab, updateDiffTab } from '../../../entities/workspace-tab/model/diff-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { getGitFileAtBase, getGitFileAtHead } from '../../../platform/tauri/git/workspace.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

interface UseOpenWorkspaceDiffOptions {
  activeRepository: Pick<Repository, 'baseBranch'> | null;
  activeThread: Pick<Thread, 'worktreePath'> | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** A diff reads native's prior comparison path whenever it provides one. */
export function originalPathForChange(change: ChangeEntry): string {
  return change.previousPath ?? change.path;
}

/** Opens and loads a committed workspace diff without changing split state. */
export function useOpenWorkspaceDiff({
  activeRepository,
  activeThread,
  setRouteDirect,
  setWorkspaceTabs,
}: UseOpenWorkspaceDiffOptions): {
  openWorkspaceDiff: (change: ChangeEntry, basis?: 'head' | 'base') => void;
} {
  const openWorkspaceDiff = useCallback((change: ChangeEntry, basis: 'head' | 'base' = 'head'): void => {
    if (!activeThread) return;
    const path = `${activeThread.worktreePath}/${change.path}`;
    const name = change.path.split('/').at(-1) ?? change.path;
    setWorkspaceTabs((current) => openDiffTab(current, {
      name, path, relPath: change.path, worktreePath: activeThread.worktreePath,
    }));
    setRouteDirect('live');
    const modified = change.status === 'D'
      ? Promise.resolve({ content: '', language: 'plaintext' })
      : readWorkspaceFile(path);
    const originalPath = originalPathForChange(change);
    const original = basis === 'base' && activeRepository
      ? getGitFileAtBase(activeThread.worktreePath, activeRepository.baseBranch, originalPath)
      : getGitFileAtHead(activeThread.worktreePath, originalPath);
    void Promise.all([original, modified])
      .then(([original, loaded]) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        original: original ?? '', content: loaded.content, savedContent: loaded.content,
        language: loaded.language, dirty: false, error: null,
      })))
      .catch((error: unknown) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        error: errorMessage(error),
      })));
  }, [activeRepository, activeThread, setRouteDirect, setWorkspaceTabs]);

  return { openWorkspaceDiff };
}
