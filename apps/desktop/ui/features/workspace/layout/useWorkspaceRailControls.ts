import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import {
  isWorkspaceRightPanelVisible,
  nextWorkspaceRailVisibility,
  reconcileWorkspaceRailVisibility,
  type WorkspaceRailSide,
  type WorkspaceRailVisibility,
} from './workspace-rail-selectors.js';

export interface WorkspaceRailControlsPort {
  setGitChangesRequest: Dispatch<SetStateAction<number>>;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
}

interface UseWorkspaceRailControlsOptions {
  hasActiveThread: boolean;
  hasWorkspaceSplit: boolean;
  isLive: boolean;
  port: WorkspaceRailControlsPort;
  visibility: WorkspaceRailVisibility;
}

/** Owns rail exclusivity and one-shot right-rail requests from the workspace canvas. */
export function useWorkspaceRailControls({
  hasActiveThread,
  hasWorkspaceSplit,
  isLive,
  port,
  visibility,
}: UseWorkspaceRailControlsOptions): {
  showGitChanges: () => void;
  showRight: boolean;
  showSidePanel: (side: WorkspaceRailSide, open: boolean) => void;
} {
  const {
    setGitChangesRequest,
    setWorkspaceRailVisibility,
  } = port;

  const previousHasSplitRef = useRef(hasWorkspaceSplit);

  useLayoutEffect(() => {
    const previous = previousHasSplitRef.current;
    previousHasSplitRef.current = hasWorkspaceSplit;
    setWorkspaceRailVisibility((current) => (
      reconcileWorkspaceRailVisibility(current, hasWorkspaceSplit, previous)
    ));
  }, [hasWorkspaceSplit, setWorkspaceRailVisibility, visibility]);

  const showSidePanel = useCallback((side: WorkspaceRailSide, open: boolean): void => {
    setWorkspaceRailVisibility((current) => (
      nextWorkspaceRailVisibility(current, side, open, hasWorkspaceSplit)
    ));
  }, [hasWorkspaceSplit, setWorkspaceRailVisibility]);

  const showGitChanges = useCallback((): void => {
    showSidePanel('right', true);
    setGitChangesRequest((request) => request + 1);
  }, [setGitChangesRequest, showSidePanel]);

  return {
    showGitChanges,
    showRight: isWorkspaceRightPanelVisible(visibility, isLive, hasActiveThread),
    showSidePanel,
  };
}
