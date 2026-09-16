import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';

export interface WorkspaceSplit {
  tabId: string;
  side: 'left' | 'right';
}

export interface WorkspaceSplitBounds {
  min: number;
  max: number;
}

export type WorkspaceSplitContentKind = WorkspaceTab['kind'];

export interface WorkspaceSplitLayout {
  defaultLeftRatio: number;
  status: 'implemented' | 'planned';
}

/** The single catalog for split defaults. */
export const WORKSPACE_SPLIT_LAYOUTS = {
  chat: { defaultLeftRatio: 0.5, status: 'planned' },
  plan: { defaultLeftRatio: 0.5, status: 'planned' },
  edit: { defaultLeftRatio: 0.5, status: 'planned' },
  diff: { defaultLeftRatio: 0.5, status: 'planned' },
  'review-finding': { defaultLeftRatio: 0.5, status: 'planned' },
  terminal: { defaultLeftRatio: 0.5, status: 'planned' },
  markdown: { defaultLeftRatio: 0.5, status: 'implemented' },
  output: { defaultLeftRatio: 0.5, status: 'planned' },
} as const satisfies Record<WorkspaceSplitContentKind, WorkspaceSplitLayout>;

export const DEFAULT_WORKSPACE_SPLIT_LEFT_RATIO = 0.5;
export const WORKSPACE_SPLIT_PANE_MIN_WIDTH = 240;
export const WORKSPACE_SPLIT_HANDLE_WIDTH = 1;

export interface WorkspaceLayoutSelection {
  activePlanId: string | null;
  activeWorkspaceTab: WorkspaceTab | null;
  hasActiveWorkspaceTab: boolean;
  hasWorkspaceSplit: boolean;
  physicalLeftWorkspaceTab: WorkspaceTab | null;
  primaryWorkspaceTab: WorkspaceTab | null;
  primaryWorkspaceTabs: WorkspaceTab[];
  splitWorkspaceTab: WorkspaceTab | null;
  workspaceSplitDefaultRatio: number;
}

/**
 * Derives the two center panes without treating an intentionally empty active
 * id as permission to select the first tab.
 */
export function selectWorkspaceLayout(
  workspaceTabs: WorkspaceTabsState,
  workspaceSplit: WorkspaceSplit | null,
): WorkspaceLayoutSelection {
  const hasActiveWorkspaceTab = workspaceTabs.activeId !== '';
  const activeWorkspaceTab = !hasActiveWorkspaceTab
    ? null
    : workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId) ?? workspaceTabs.tabs[0] ?? null;
  const splitWorkspaceTab = workspaceSplit
    ? workspaceTabs.tabs.find((tab) => tab.id === workspaceSplit.tabId) ?? null
    : null;
  const primaryWorkspaceTabs = splitWorkspaceTab
    ? workspaceTabs.tabs.filter((tab) => tab.id !== splitWorkspaceTab.id)
    : workspaceTabs.tabs;
  const primaryWorkspaceTab = !hasActiveWorkspaceTab
    ? null
    : primaryWorkspaceTabs.find((tab) => tab.id === workspaceTabs.activeId) ?? primaryWorkspaceTabs[0] ?? null;
  const hasWorkspaceSplit = splitWorkspaceTab !== null && primaryWorkspaceTab !== null;
  const physicalLeftWorkspaceTab = workspaceSplit?.side === 'left'
    ? splitWorkspaceTab
    : primaryWorkspaceTab;

  return {
    activePlanId: activeWorkspaceTab?.kind === 'plan' ? activeWorkspaceTab.planId : null,
    activeWorkspaceTab,
    hasActiveWorkspaceTab,
    hasWorkspaceSplit,
    physicalLeftWorkspaceTab,
    primaryWorkspaceTab,
    primaryWorkspaceTabs,
    splitWorkspaceTab,
    workspaceSplitDefaultRatio: physicalLeftWorkspaceTab
      ? workspaceSplitLayoutFor(physicalLeftWorkspaceTab).defaultLeftRatio
      : DEFAULT_WORKSPACE_SPLIT_LEFT_RATIO,
  };
}

export function getWorkspaceSplitBounds(containerWidth: number): WorkspaceSplitBounds {
  const availableWidth = Math.max(0, Math.floor(containerWidth) - WORKSPACE_SPLIT_HANDLE_WIDTH);
  const min = Math.min(WORKSPACE_SPLIT_PANE_MIN_WIDTH, Math.floor(availableWidth / 2));
  return { min, max: Math.max(min, availableWidth - min) };
}

export function workspaceSplitLayoutFor(leftPane: WorkspaceTab): WorkspaceSplitLayout {
  return WORKSPACE_SPLIT_LAYOUTS[leftPane.kind];
}

function availableWorkspaceSplitWidth(containerWidth: number): number {
  return Math.max(0, Math.floor(containerWidth) - WORKSPACE_SPLIT_HANDLE_WIDTH);
}

export function clampWorkspaceSplitLeftWidth(requested: number, bounds: WorkspaceSplitBounds): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(requested)));
}

export function workspaceSplitLeftWidthForRatio(
  containerWidth: number,
  ratio: number,
  bounds = getWorkspaceSplitBounds(containerWidth),
): number {
  return clampWorkspaceSplitLeftWidth(availableWorkspaceSplitWidth(containerWidth) * ratio, bounds);
}

export function workspaceSplitRatioForLeftWidth(
  containerWidth: number,
  width: number,
  bounds = getWorkspaceSplitBounds(containerWidth),
): number {
  const availableWidth = availableWorkspaceSplitWidth(containerWidth);
  if (availableWidth === 0) return DEFAULT_WORKSPACE_SPLIT_LEFT_RATIO;
  return clampWorkspaceSplitLeftWidth(width, bounds) / availableWidth;
}
