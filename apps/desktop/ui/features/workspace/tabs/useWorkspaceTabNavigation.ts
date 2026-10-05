import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { activateTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

interface UseWorkspaceTabNavigationOptions {
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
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
  workspaceTabs,
}: UseWorkspaceTabNavigationOptions): WorkspaceTabNavigationPort {
  const activateWorkspaceTab = useCallback((id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab || tab.id === workspaceTabs.activeId) return;
    if (tab.kind === 'chat' && tab.threadId) setActiveThreadId(tab.threadId);
    setWorkspaceTabs((current) => activateTab(current, id));
  }, [setActiveThreadId, setWorkspaceTabs, workspaceTabs]);

  return { activateWorkspaceTab };
}
