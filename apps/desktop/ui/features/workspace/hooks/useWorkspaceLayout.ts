import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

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
  gitChangesRequest: number;
  pendingWorkspaceSplitFile: PendingWorkspaceSplitFile | null;
  rightPanel: boolean;
  rightWidth: number;
  setPendingWorkspaceSplitFile: Setter<PendingWorkspaceSplitFile | null>;
  setRightWidth: Setter<number>;
  setSidebarWidth: Setter<number>;
  setWorkspaceRailVisibility: Setter<WorkspaceRailVisibility>;
  setWorkspaceSplit: Setter<WorkspaceSplit | null>;
  showGitChanges: () => void;
  showRight: boolean;
  showSidePanel: (side: WorkspaceRailSide, open: boolean) => void;
  sidebarOpen: boolean;
  sidebarWidth: number;
  workspaceRailVisibility: WorkspaceRailVisibility;
  workspaceSplitContainerWidth: number;
  workspaceSplit: WorkspaceSplit | null;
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
  const [rightWidth, setRightWidth] = useState<number>(RAIL_WIDTH.default);
  const [sidebarWidth, setSidebarWidth] = useState<number>(RAIL_WIDTH.default);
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
    gitChangesRequest,
    pendingWorkspaceSplitFile,
    rightPanel,
    rightWidth,
    setPendingWorkspaceSplitFile,
    setRightWidth,
    setSidebarWidth,
    setWorkspaceRailVisibility,
    setWorkspaceSplit,
    showGitChanges: rails.showGitChanges,
    showRight: rails.showRight,
    showSidePanel: rails.showSidePanel,
    sidebarOpen,
    sidebarWidth,
    workspaceRailVisibility,
    workspaceSplitContainerWidth,
    workspaceSplit,
  };
}
