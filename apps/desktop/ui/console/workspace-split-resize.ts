import type { WorkspaceTab } from './workspace-tabs.js';

export interface WorkspaceSplitBounds {
  min: number;
  max: number;
}

export type WorkspaceSplitContentKind = WorkspaceTab['kind'];

export interface WorkspaceSplitLayout {
  defaultLeftRatio: number;
  status: 'implemented' | 'planned';
}

/**
 * The single catalog for split defaults.
 *
 * Markdown is explicitly approved at 50/50 when it is the physical left pane.
 * The remaining neutral entries preserve today's behavior while making future
 * content-specific defaults an explicit product decision rather than a hidden
 * conditional in the split renderer.
 */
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

/** The preferred lower bound for either open center workspace. */
export const WORKSPACE_SPLIT_PANE_MIN_WIDTH = 240;

/** The inline Astryx divider occupies one pixel of the center split grid. */
export const WORKSPACE_SPLIT_HANDLE_WIDTH = 1;

export function getWorkspaceSplitBounds(containerWidth: number): WorkspaceSplitBounds {
  const availableWidth = Math.max(0, Math.floor(containerWidth) - WORKSPACE_SPLIT_HANDLE_WIDTH);
  const min = Math.min(WORKSPACE_SPLIT_PANE_MIN_WIDTH, Math.floor(availableWidth / 2));

  return {
    min,
    max: Math.max(min, availableWidth - min),
  };
}

export function workspaceSplitLayoutFor(leftPane: WorkspaceTab): WorkspaceSplitLayout {
  return WORKSPACE_SPLIT_LAYOUTS[leftPane.kind];
}

function availableWorkspaceSplitWidth(containerWidth: number): number {
  return Math.max(0, Math.floor(containerWidth) - WORKSPACE_SPLIT_HANDLE_WIDTH);
}

export function clampWorkspaceSplitLeftWidth(
  requested: number,
  bounds: WorkspaceSplitBounds,
): number {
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
