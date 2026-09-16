import { useState, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { useWorkspaceRailControls } from '../layout/useWorkspaceRailControls.js';
import {
  selectWorkspaceRailVisibility,
  type WorkspaceRailSide,
  type WorkspaceRailVisibility,
} from '../layout/workspace-rail-selectors.js';
import type { WorkspaceSplit } from '../tabs/model/selectWorkspaceLayout.js';
import { useWorkspaceSplit, type WorkspaceSplitRuntime } from '../tabs/runtime/useWorkspaceSplit.js';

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
  planInspectorHost: HTMLDivElement | null;
  reviewRequest: number;
  rightPanel: boolean;
  rightWidth: number;
  setPendingWorkspaceSplitFile: Setter<PendingWorkspaceSplitFile | null>;
  setPlanInspectorHost: Setter<HTMLDivElement | null>;
  setRightWidth: Setter<number>;
  setSidebarWidth: Setter<number>;
  setWorkspaceRailVisibility: Setter<WorkspaceRailVisibility>;
  setWorkspaceSplit: Setter<WorkspaceSplit | null>;
  showGitChanges: () => void;
  showGitReview: () => void;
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
  const [workspaceSplit, setWorkspaceSplit] = useState<WorkspaceSplit | null>(null);
  const [pendingWorkspaceSplitFile, setPendingWorkspaceSplitFile] =
    useState<PendingWorkspaceSplitFile | null>(null);
  const [workspaceSplitLeftRatio, setWorkspaceSplitLeftRatio] = useState<number | null>(null);
  const [workspaceSplitContainerWidth, setWorkspaceSplitContainerWidth] = useState(0);
  const [workspaceRailVisibility, setWorkspaceRailVisibility] = useState<WorkspaceRailVisibility>({
    sidebarOpen: true,
    filesPanelOpen: true,
  });
  const [gitChangesRequest, setGitChangesRequest] = useState(0);
  const [reviewRequest, setReviewRequest] = useState(0);
  const [rightWidth, setRightWidth] = useState(280);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [planInspectorHost, setPlanInspectorHost] = useState<HTMLDivElement | null>(null);

  const split = useWorkspaceSplit({
    actions: {
      setContainerWidth: setWorkspaceSplitContainerWidth,
      setLeftRatio: setWorkspaceSplitLeftRatio,
      setSplit: setWorkspaceSplit,
    },
    state: {
      containerWidth: workspaceSplitContainerWidth,
      leftRatio: workspaceSplitLeftRatio,
      split: workspaceSplit,
      tabs: workspaceTabs,
    },
  });
  const { sidebarOpen, rightPanel } = selectWorkspaceRailVisibility(workspaceRailVisibility);
  const rails = useWorkspaceRailControls({
    hasActiveThread,
    hasWorkspaceSplit: split.hasWorkspaceSplit,
    isLive,
    port: {
      setGitChangesRequest,
      setReviewRequest,
      setWorkspaceRailVisibility,
    },
    visibility: workspaceRailVisibility,
  });

  return {
    ...split,
    gitChangesRequest,
    pendingWorkspaceSplitFile,
    planInspectorHost,
    reviewRequest,
    rightPanel,
    rightWidth,
    setPendingWorkspaceSplitFile,
    setPlanInspectorHost,
    setRightWidth,
    setSidebarWidth,
    setWorkspaceRailVisibility,
    setWorkspaceSplit,
    showGitChanges: rails.showGitChanges,
    showGitReview: rails.showGitReview,
    showRight: rails.showRight,
    showSidePanel: rails.showSidePanel,
    sidebarOpen,
    sidebarWidth,
    workspaceRailVisibility,
    workspaceSplitContainerWidth,
    workspaceSplit,
  };
}
