import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

type WorkspaceSplitSide = 'left' | 'right';

type PendingWorkspaceSplitFile = {
  path: string;
  side: WorkspaceSplitSide;
};

interface UsePendingSplitFileOptions {
  moveWorkspaceTabToSplit: (id: string, side: WorkspaceSplitSide) => void;
  pendingWorkspaceSplitFile: PendingWorkspaceSplitFile | null;
  setPendingWorkspaceSplitFile: Dispatch<SetStateAction<PendingWorkspaceSplitFile | null>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Settles a Files-rail split request after its asynchronous tab creation. */
export function usePendingSplitFile({
  moveWorkspaceTabToSplit,
  pendingWorkspaceSplitFile,
  setPendingWorkspaceSplitFile,
  workspaceTabs,
}: UsePendingSplitFileOptions): void {
  useEffect(() => {
    if (!pendingWorkspaceSplitFile) return;
    // A file request is held by path because its tab might not exist yet.
    const tab = workspaceTabs.tabs.find(
      (item) => (item.kind === 'edit' || item.kind === 'markdown')
        && item.path === pendingWorkspaceSplitFile.path,
    );
    if (!tab) return;
    setPendingWorkspaceSplitFile(null);
    moveWorkspaceTabToSplit(tab.id, pendingWorkspaceSplitFile.side);
  }, [pendingWorkspaceSplitFile, workspaceTabs]);
}
