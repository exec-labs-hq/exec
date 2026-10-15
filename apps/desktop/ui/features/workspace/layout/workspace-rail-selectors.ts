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
        filesPanelOpen: open && hasWorkspaceSplit ? false : current.filesPanelOpen,
      }
    : {
        sidebarOpen: open && hasWorkspaceSplit ? false : current.sidebarOpen,
        filesPanelOpen: open,
      };
}

/** Only a visible split limits the workspace to one outer rail. Closing the split restores both rails. */
export function reconcileWorkspaceRailVisibility(
  current: WorkspaceRailVisibility,
  hasWorkspaceSplit: boolean,
  previousHasWorkspaceSplit?: boolean,
): WorkspaceRailVisibility {
  if (previousHasWorkspaceSplit && !hasWorkspaceSplit) {
    return { sidebarOpen: true, filesPanelOpen: true };
  }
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
