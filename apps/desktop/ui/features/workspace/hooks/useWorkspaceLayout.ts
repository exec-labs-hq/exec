import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { useWorkspaceRailControls } from '../layout/useWorkspaceRailControls.js';
import {
  selectWorkspaceRailVisibility,
  type WorkspaceRailSide,
  type WorkspaceRailVisibility,
} from '../layout/workspace-rail-selectors.js';
import { mergeWorkspaceSplit, type WorkspaceSplit } from '../tabs/model/selectWorkspaceLayout.js';
import { useWorkspaceSplit, type WorkspaceSplitRuntime } from '../tabs/runtime/useWorkspaceSplit.js';
import { RAIL_WIDTH } from '../../../components/layout/rail-width.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
export type PendingWorkspaceSplitFile = { path: string; side: WorkspaceSplit['side'] };

export interface UseWorkspaceLayoutOptions {
  hasActiveThread: boolean;
  isLive: boolean;
  workspaceTabs: WorkspaceTabsState;
}

export interface WorkspaceLayoutRuntime extends WorkspaceSplitRuntime {
  canShowRight: boolean;
  gitChangesRequest: number;
  pendingWorkspaceSplitFile: PendingWorkspaceSplitFile | null;
  leftRailWidth: number;
  rightRailWidth: number;
  rightPanel: boolean;
  setPendingWorkspaceSplitFile: Setter<PendingWorkspaceSplitFile | null>;
  setLeftRailWidth: Setter<number>;
  setRightRailWidth: Setter<number>;
  setWorkspaceRailVisibility: Setter<WorkspaceRailVisibility>;
  setWorkspaceSplit: Setter<WorkspaceSplit | null>;
  showGitChanges: () => void;
  showRight: boolean;
  showSidePanel: (side: WorkspaceRailSide, open: boolean) => void;
  sidebarOpen: boolean;
  workspaceRailVisibility: WorkspaceRailVisibility;
  workspaceSplitContainerWidth: number;
  workspaceSplit: WorkspaceSplit | null;
}

const NARROW_VIEWPORT_QUERY = '(width < 980px)';

function isNarrowViewportNow(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(NARROW_VIEWPORT_QUERY).matches;
  }
  return window.innerWidth > 0 && window.innerWidth < 980;
}
/** Owns split geometry, rail exclusivity, and the shell layout's durable view state. */
export function useWorkspaceLayout({
  hasActiveThread,
  isLive,
  workspaceTabs,
}: UseWorkspaceLayoutOptions): WorkspaceLayoutRuntime {
  const [workspaceSplit, setRawWorkspaceSplit] = useState<WorkspaceSplit | null>(null);
  const setWorkspaceSplit = useCallback<Setter<WorkspaceSplit | null>>((update) => {
    setRawWorkspaceSplit((current) => (
      typeof update === 'function'
        ? update(current)
        : mergeWorkspaceSplit(current, update)
    ));
  }, []);
  const [pendingWorkspaceSplitFile, setPendingWorkspaceSplitFile] =
    useState<PendingWorkspaceSplitFile | null>(null);
  const [workspaceSplitLeftRatio, setWorkspaceSplitLeftRatio] = useState<number | null>(null);
  const [workspaceSplitContainerWidth, setWorkspaceSplitContainerWidth] = useState(0);
  const [workspaceRailVisibility, setWorkspaceRailVisibility] = useState<WorkspaceRailVisibility>({
    sidebarOpen: true,
    filesPanelOpen: true,
  });
  const [gitChangesRequest, setGitChangesRequest] = useState(0);
  const [leftRailWidth, setLeftRailWidth] = useState<number>(RAIL_WIDTH.default);
  const [rightRailWidth, setRightRailWidth] = useState<number>(RAIL_WIDTH.rightDefault);
  const [narrowViewport, setNarrowViewport] = useState<boolean>(isNarrowViewportNow);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(NARROW_VIEWPORT_QUERY);
    setNarrowViewport(media.matches);
    const onChange = (event: MediaQueryListEvent): void => setNarrowViewport(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  const { sidebarOpen, rightPanel } = selectWorkspaceRailVisibility(workspaceRailVisibility);
  const split = useWorkspaceSplit({
    actions: {
      setContainerWidth: setWorkspaceSplitContainerWidth,
      setLeftRatio: setWorkspaceSplitLeftRatio,
      setSplit: setRawWorkspaceSplit,
    },
    state: {
      containerWidth: workspaceSplitContainerWidth,
      leftRatio: workspaceSplitLeftRatio,
      split: workspaceSplit,
      tabs: workspaceTabs,
    },
  });
  const rails = useWorkspaceRailControls({
    hasActiveThread,
    hasWorkspaceSplit: isLive && split.hasWorkspaceSplit,
    isLive,
    port: {
      setGitChangesRequest,
      setWorkspaceRailVisibility,
    },
    visibility: workspaceRailVisibility,
  });

  return {
    ...split,
    canShowRight: !narrowViewport,
    gitChangesRequest,
    pendingWorkspaceSplitFile,
    leftRailWidth,
    rightRailWidth,
    rightPanel,
    setPendingWorkspaceSplitFile,
    setLeftRailWidth,
    setRightRailWidth,
    setWorkspaceRailVisibility,
    setWorkspaceSplit,
    showGitChanges: rails.showGitChanges,
    showRight: rails.showRight && !narrowViewport,
    showSidePanel: rails.showSidePanel,
    sidebarOpen,
    workspaceRailVisibility,
    workspaceSplitContainerWidth,
    workspaceSplit,
  };
}
