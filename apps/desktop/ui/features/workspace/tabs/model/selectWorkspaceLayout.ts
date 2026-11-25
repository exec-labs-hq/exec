import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';

export type WorkspaceSplitGroup = 'browser' | 'canvas' | 'artifact';

export interface WorkspaceSplit {
  /** The tab shown in the split pane. */
  tabId: string;
  side: 'left' | 'right';
  /**
   * Set when the pane holds a group of tabs rather than one: with 'browser',
   * every browser tab lives in the split pane's strip, like a browser window
   * beside the work, and closing the shown one falls back to another.
   */
  group?: WorkspaceSplitGroup;
  /** Explicit tab ids retained in the split pane when another tab joins it. */
  tabIds?: readonly string[];
}

export function mergeWorkspaceSplit(
  current: WorkspaceSplit | null,
  next: WorkspaceSplit | null,
  preserveSide = true,
): WorkspaceSplit | null {
  if (!next) return null;
  if (!current) return next;
  const side = preserveSide ? current.side : next.side;
  const group = next.group ?? current.group;
  if (current.group && current.group === next.group && !current.tabIds && !next.tabIds) {
    return { tabId: next.tabId, side, group };
  }
  const tabIds = [...new Set([
    ...(current.tabIds ?? [current.tabId]),
    ...(next.tabIds ?? [next.tabId]),
  ])];
  return {
    tabId: next.tabId,
    side,
    ...(group ? { group } : {}),
    tabIds,
  };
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
  edit: { defaultLeftRatio: 0.5, status: 'planned' },
  diff: { defaultLeftRatio: 0.5, status: 'planned' },
  terminal: { defaultLeftRatio: 0.5, status: 'planned' },
  markdown: { defaultLeftRatio: 0.5, status: 'implemented' },
  output: { defaultLeftRatio: 0.5, status: 'planned' },
  // The browser opens on the right and owns ~60%; the left pane keeps ~40%.
  browser: { defaultLeftRatio: 0.4, status: 'implemented' },
  // Computer use mirror opens on the right and owns 60%; the left pane keeps 40%.
  computer: { defaultLeftRatio: 0.4, status: 'implemented' },
  canvas: { defaultLeftRatio: 0.38, status: 'implemented' },
  artifact: { defaultLeftRatio: 0.4, status: 'implemented' },
  preview: { defaultLeftRatio: 0.5, status: 'planned' },
} as const satisfies Record<WorkspaceSplitContentKind, WorkspaceSplitLayout>;

export const DEFAULT_WORKSPACE_SPLIT_LEFT_RATIO = 0.5;
/** The video editor needs the wide stage a film is judged on, so chat keeps a slim column beside it. */
export const VIDEO_EDITOR_SPLIT_LEFT_RATIO = 0.28;
export const WORKSPACE_SPLIT_PANE_MIN_WIDTH = 240;
export const WORKSPACE_SPLIT_HANDLE_WIDTH = 1;

export interface WorkspaceLayoutSelection {
  activeWorkspaceTab: WorkspaceTab | null;
  hasActiveWorkspaceTab: boolean;
  hasWorkspaceSplit: boolean;
  physicalLeftWorkspaceTab: WorkspaceTab | null;
  primaryWorkspaceTab: WorkspaceTab | null;
  primaryWorkspaceTabs: WorkspaceTab[];
  splitWorkspaceTab: WorkspaceTab | null;
  /** Every tab in the split pane's strip (one, or the whole browser group). */
  splitWorkspaceTabs: WorkspaceTab[];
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
  const shownSplitTab = workspaceSplit
    ? workspaceTabs.tabs.find((tab) => tab.id === workspaceSplit.tabId) ?? null
    : null;
  const isGroupedSplit = workspaceSplit !== null && (
    shownSplitTab?.kind === 'browser'
    || shownSplitTab?.kind === 'canvas'
    || shownSplitTab?.kind === 'artifact'
    || workspaceSplit.group === 'browser'
    || workspaceSplit.group === 'canvas'
    || workspaceSplit.group === 'artifact'
  );
  const splitTabIds = new Set<string>(workspaceSplit?.tabIds);
  if (shownSplitTab) splitTabIds.add(shownSplitTab.id);
  const splitWorkspaceTabs = workspaceSplit
    ? workspaceTabs.tabs.filter(
      (tab) => (isGroupedSplit && (tab.kind === 'browser' || tab.kind === 'canvas' || tab.kind === 'artifact'))
        || splitTabIds.has(tab.id),
    )
    : [];
  // The shown tab closed: the neighbour the person saw last takes its place.
  const splitWorkspaceTab = shownSplitTab ?? splitWorkspaceTabs[splitWorkspaceTabs.length - 1] ?? null;
  const primaryWorkspaceTabs = splitWorkspaceTabs.length > 0
    ? workspaceTabs.tabs.filter((tab) => !splitWorkspaceTabs.includes(tab))
    : workspaceTabs.tabs;
  const primaryWorkspaceTab = !hasActiveWorkspaceTab
    ? null
    : primaryWorkspaceTabs.find((tab) => tab.id === workspaceTabs.activeId) ?? primaryWorkspaceTabs[0] ?? null;
  const hasWorkspaceSplit = splitWorkspaceTab !== null && primaryWorkspaceTab !== null;
  const physicalLeftWorkspaceTab = workspaceSplit?.side === 'left'
    ? splitWorkspaceTab
    : primaryWorkspaceTab;

  return {
    activeWorkspaceTab,
    hasActiveWorkspaceTab,
    hasWorkspaceSplit,
    physicalLeftWorkspaceTab,
    primaryWorkspaceTab,
    primaryWorkspaceTabs,
    splitWorkspaceTab,
    splitWorkspaceTabs,
    // A browser or computer mirror split pins the ratio so the right pane owns
    // its layout (60% for browser or computer) regardless of what tab
    // sits in the left pane; other splits let the left pane's own kind decide.
    workspaceSplitDefaultRatio: splitWorkspaceTab?.kind === 'canvas' && isEditorSurface(splitWorkspaceTab)
      ? VIDEO_EDITOR_SPLIT_LEFT_RATIO
      : splitWorkspaceTab?.kind === 'canvas'
      ? WORKSPACE_SPLIT_LAYOUTS.canvas.defaultLeftRatio
      : splitWorkspaceTab?.kind === 'artifact'
      ? WORKSPACE_SPLIT_LAYOUTS.artifact.defaultLeftRatio
      : splitWorkspaceTab?.kind === 'computer'
      ? WORKSPACE_SPLIT_LAYOUTS.computer.defaultLeftRatio
      : splitWorkspaceTab?.kind === 'browser'
        ? WORKSPACE_SPLIT_LAYOUTS.browser.defaultLeftRatio
        : physicalLeftWorkspaceTab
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

/** Width shared by the two panes once the divider is taken out. */
export function availableWorkspaceSplitWidth(containerWidth: number): number {
  return Math.max(0, Math.floor(containerWidth) - WORKSPACE_SPLIT_HANDLE_WIDTH);
}

/**
 * Bounds for the physical left pane when the chat pane has a protected minimum
 * width. The chat pane is the left pane on a right-side split and the right
 * pane on a left-side split, so the protected edge flips with the side.
 */
export function getProtectedChatSplitBounds(
  containerWidth: number,
  chatMinWidth: number,
  side: WorkspaceSplit['side'],
): WorkspaceSplitBounds {
  const base = getWorkspaceSplitBounds(containerWidth);
  if (side === 'right') return { min: Math.min(base.max, chatMinWidth), max: base.max };
  const max = Math.min(base.max, availableWorkspaceSplitWidth(containerWidth) - chatMinWidth);
  return { min: base.min, max: Math.max(base.min, max) };
}

/**
 * Grid tracks for the split container: left pane, divider, right pane. A
 * protected chat pane keeps its minimum on whichever track it occupies, so it
 * cannot shrink even for the frames before React catches up with a resize.
 */
export function workspaceSplitGridColumns(
  side: WorkspaceSplit['side'],
  leftWidth: number,
  bounds: WorkspaceSplitBounds,
  chatMinWidth: number | null,
): string {
  const right = side === 'left' && chatMinWidth !== null ? `minmax(${chatMinWidth}px, 1fr)` : 'minmax(0, 1fr)';
  return `minmax(${bounds.min}px, ${leftWidth}px) ${WORKSPACE_SPLIT_HANDLE_WIDTH}px ${right}`;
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
