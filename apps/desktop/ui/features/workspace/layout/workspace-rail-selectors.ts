export interface WorkspaceRailVisibility {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
}

export type WorkspaceRailSide = 'left' | 'right';

export function selectWorkspaceRailVisibility(visibility: WorkspaceRailVisibility): {
  sidebarOpen: boolean;
  rightPanel: boolean;
} {
  return { sidebarOpen: visibility.sidebarOpen, rightPanel: visibility.filesPanelOpen };
}

export function nextWorkspaceRailVisibility(
  current: WorkspaceRailVisibility,
  side: WorkspaceRailSide,
  open: boolean,
  hasWorkspaceSplit: boolean,
): WorkspaceRailVisibility {
  return side === 'left'
    ? {
        sidebarOpen: open,
        filesPanelOpen: hasWorkspaceSplit && open ? false : current.filesPanelOpen,
      }
    : {
        sidebarOpen: hasWorkspaceSplit && open ? false : current.sidebarOpen,
        filesPanelOpen: open,
      };
}

/** A split never renders both outer rails, including after a live refresh. */
export function reconcileWorkspaceRailVisibility(
  current: WorkspaceRailVisibility,
  hasWorkspaceSplit: boolean,
): WorkspaceRailVisibility {
  return hasWorkspaceSplit && current.sidebarOpen && current.filesPanelOpen
    ? { sidebarOpen: true, filesPanelOpen: false }
    : current;
}

export function isWorkspaceRightPanelVisible(
  visibility: WorkspaceRailVisibility,
  isLive: boolean,
  hasActiveThread: boolean,
): boolean {
  return visibility.filesPanelOpen && isLive && hasActiveThread;
}
