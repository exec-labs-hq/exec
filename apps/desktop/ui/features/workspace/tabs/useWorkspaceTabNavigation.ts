import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { activateTab, type WorkspaceTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

type WorkspaceRailVisibility = {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
};

interface UseWorkspaceTabNavigationOptions {
  activeWorkspaceTab: WorkspaceTab | null;
  confirmLeave: () => Promise<boolean>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Minimal navigation capability a workspace host may hand to another feature. */
export interface WorkspaceTabNavigationPort {
  activateWorkspaceTab: (id: string) => void;
}

/** Activates tabs only after preserving the active Plan's leave guard. */
export function useWorkspaceTabNavigation({
  activeWorkspaceTab,
  confirmLeave,
  setActiveThreadId,
  setWorkspaceRailVisibility,
  setWorkspaceTabs,
  workspaceTabs,
}: UseWorkspaceTabNavigationOptions): WorkspaceTabNavigationPort {
  const activateWorkspaceTab = useCallback((id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab || tab.id === workspaceTabs.activeId) return;
    const activate = (): void => {
      if (tab.kind === 'chat' && tab.threadId) setActiveThreadId(tab.threadId);
      if (tab.kind === 'plan') {
        setWorkspaceRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
      }
      setWorkspaceTabs((current) => activateTab(current, id));
    };
    if (activeWorkspaceTab?.kind === 'plan') {
      void confirmLeave().then((mayLeave) => { if (mayLeave) activate(); });
      return;
    }
    activate();
  }, [
    activeWorkspaceTab,
    confirmLeave,
    setActiveThreadId,
    setWorkspaceRailVisibility,
    setWorkspaceTabs,
    workspaceTabs,
  ]);

  return { activateWorkspaceTab };
}
