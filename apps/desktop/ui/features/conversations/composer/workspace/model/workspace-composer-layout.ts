/**
 * Pure workspace composer placement policy.
 *
 * The composer is one persistent control, never a child of either split pane.
 */
interface ComposerEligibleTab {
  id: string;
  kind: string;
}

export interface WorkspaceComposerDockInsets {
  left: number;
  right: number;
}

/** Selects the visible non-terminal pane that owns the one composer. */
export function resolveWorkspaceComposerOwner<T extends ComposerEligibleTab>(
  visibleTabs: readonly (T | null)[],
  activeTab: T | null,
  preferredTab: T | null,
): T | null {
  const eligible = visibleTabs.filter((tab): tab is T => tab !== null && tab.kind !== 'terminal');
  if (preferredTab && eligible.some((tab) => tab.id === preferredTab.id)) return preferredTab;
  if (activeTab && eligible.some((tab) => tab.id === activeTab.id)) return activeTab;
  return eligible[0] ?? null;
}

/** Returns null until split geometry and an eligible owner are both available. */
export function workspaceComposerDockInsets(
  ownerId: string | null,
  leftTabId: string | null,
  containerWidth: number,
  leftWidth: number | null,
): WorkspaceComposerDockInsets | null {
  if (!ownerId) return null;
  if (!leftTabId) return { left: 0, right: 0 };
  if (containerWidth <= 0 || leftWidth === null) return null;
  const boundedLeftWidth = Math.max(0, Math.min(containerWidth, leftWidth));
  return ownerId === leftTabId
    ? { left: 0, right: containerWidth - boundedLeftWidth }
    : { left: Math.min(containerWidth, boundedLeftWidth + 1), right: 0 };
}
