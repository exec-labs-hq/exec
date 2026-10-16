import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { mergeWorkspaceSplit, type WorkspaceSplit } from './model/selectWorkspaceLayout.js';
import { activateTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

type WorkspaceRailVisibility = {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
};

interface UseWorkspaceSplitCommandsOptions {
  activeThreadId: string | null;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
}

/** Moves a workspace tab into one side of a usable split view. */
export function useWorkspaceSplitCommands({
  activeThreadId,
  setWorkspaceRailVisibility,
  setWorkspaceSplit,
  setWorkspaceTabs,
  workspaceTabsRef,
}: UseWorkspaceSplitCommandsOptions): {
  moveWorkspaceTabToSplit: (id: string, side: WorkspaceSplit['side']) => void;
} {
  const moveWorkspaceTabToSplit = useCallback((id: string, side: WorkspaceSplit['side']): void => {
    const movingTab = workspaceTabsRef.current.tabs.find((tab) => tab.id === id);
    if (!movingTab) return;
    // Generate the replacement outside the React state updater. Updaters must
    // remain pure because Strict Mode can invoke them more than once.
    const replacement = workspaceTabsRef.current.tabs.length === 1
      ? createUntitledChat(activeThreadId)
      : null;
    setWorkspaceTabs((current) => {
      // A moved only tab leaves behind a fresh workspace, rather than an empty
      // half with no way back to a normal tab strip.
      const withPrimary = replacement && current.tabs.length === 1 && current.tabs[0]?.id === id
        ? { tabs: [...current.tabs, replacement], activeId: replacement.id }
        : current;
      if (withPrimary.activeId !== id) return withPrimary;
      const fallback = withPrimary.tabs.find((tab) => tab.id !== id);
      return fallback ? activateTab(withPrimary, fallback.id) : withPrimary;
    });
    setWorkspaceSplit((current) => mergeWorkspaceSplit(
      current,
      {
        tabId: id,
        side,
        ...(movingTab.kind === 'canvas'
          ? { group: 'canvas' as const }
          : movingTab.kind === 'browser'
            ? { group: 'browser' as const }
            : movingTab.kind === 'artifact'
              ? { group: 'artifact' as const }
              : {}),
      },
      false,
    ));
    // Split mode starts with the navigation available and the files rail out
    // of the way. The toolbar can still switch between either rail afterward.
    setWorkspaceRailVisibility({
      sidebarOpen: true,
      filesPanelOpen: false,
    });
  }, [activeThreadId, setWorkspaceRailVisibility, setWorkspaceSplit, setWorkspaceTabs, workspaceTabsRef]);

  return { moveWorkspaceTabToSplit };
}
