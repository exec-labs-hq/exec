export const MENU_WIDTH = 248;
export const SUBMENU_WIDTH = 256;
export const VIEWPORT_MARGIN = 8;

export interface WorkspaceTabCreateMenuTarget {
  x: number;
  y: number;
}

export interface WorkspaceTabCreateMenuProps {
  target: WorkspaceTabCreateMenuTarget | null;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewBrowser: () => void;
  onNewCanvas: () => void;
  onNewEditor?: () => void;
  onImportMotion?: () => void;
  onNewArtifact?: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /** False outside a repository thread, where native rejects terminal creation. */
  canUseTerminals?: boolean;
}

/** Computes viewport-bounded cascading submenu coordinates from the row or primary menu target. */
export function computeSubmenuPlacement(
  rowRect: DOMRect | null | undefined,
  target: WorkspaceTabCreateMenuTarget,
  subHeight = 260,
): { x: number; y: number } {
  const hasValidRowRect = Boolean(
    rowRect && (rowRect.width > 0 || rowRect.height > 0 || rowRect.left !== 0 || rowRect.top !== 0),
  );
  if (hasValidRowRect && rowRect) {
    let left = rowRect.right + 2;
    if (left + SUBMENU_WIDTH + VIEWPORT_MARGIN > window.innerWidth) {
      left = Math.max(VIEWPORT_MARGIN, rowRect.left - SUBMENU_WIDTH - 2);
    }
    const top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rowRect.top - 4, window.innerHeight - subHeight - VIEWPORT_MARGIN),
    );
    return { x: left, y: top };
  }
  const primaryLeft = Math.max(
    VIEWPORT_MARGIN,
    Math.min(target.x, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN),
  );
  let left = primaryLeft + MENU_WIDTH + 2;
  if (left + SUBMENU_WIDTH + VIEWPORT_MARGIN > window.innerWidth) {
    left = Math.max(VIEWPORT_MARGIN, primaryLeft - SUBMENU_WIDTH - 2);
  }
  const top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(target.y, window.innerHeight - subHeight - VIEWPORT_MARGIN),
  );
  return { x: left, y: top };
}
