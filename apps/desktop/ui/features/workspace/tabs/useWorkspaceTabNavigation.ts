import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { activateTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { revealWorkspaceSplitTab } from './model/reveal-split-tab.js';
import type { WorkspaceSplit } from './model/selectWorkspaceLayout.js';

interface UseWorkspaceTabNavigationOptions {
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Minimal navigation capability a workspace host may hand to another feature. */
export interface WorkspaceTabNavigationPort {
  activateWorkspaceTab: (id: string) => void;
}

/** Activates a workspace tab and updates the chat's owning thread. */
export function useWorkspaceTabNavigation({
  setActiveThreadId,
  setWorkspaceTabs,
  setWorkspaceSplit,
  workspaceTabs,
}: UseWorkspaceTabNavigationOptions): WorkspaceTabNavigationPort {
  const activateWorkspaceTab = useCallback((id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab) return;
    setWorkspaceSplit((current) => revealWorkspaceSplitTab(current, workspaceTabs, id));
    if (tab.kind === 'chat' && tab.threadId) setActiveThreadId(tab.threadId);
    setWorkspaceTabs((current) => activateTab(current, id));
  }, [setActiveThreadId, setWorkspaceSplit, setWorkspaceTabs, workspaceTabs]);

  return { activateWorkspaceTab };
}
