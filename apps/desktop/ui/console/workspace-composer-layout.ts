/**
 * Pure workspace composer placement policy.
 *
 * The composer is one persistent control, never a child of either split pane.
 * These helpers decide which visible non-terminal pane owns it and the exact
 * horizontal bounds of that pane without coupling the policy to React state.
 */

interface ComposerEligibleTab {
  id: string;
  kind: string;
}

export interface WorkspaceComposerDockInsets {
  left: number;
  right: number;
}

export function resolveWorkspaceComposerOwner<T extends ComposerEligibleTab>(
  visibleTabs: readonly (T | null)[],
  activeTab: T | null,
  preferredTab: T | null,
): T | null {
  // A terminal never carries the prompt box, however it was started. A person
  // types into a terminal directly, and a prompt aimed at a Terminal agent is
  // composed elsewhere and delivered into it.
  const eligible = visibleTabs.filter((tab): tab is T => tab !== null && tab.kind !== 'terminal');
  if (preferredTab && eligible.some((tab) => tab.id === preferredTab.id)) return preferredTab;
  if (activeTab && eligible.some((tab) => tab.id === activeTab.id)) return activeTab;
  return eligible[0] ?? null;
}

/**
 * Return null when there is no owner or split geometry is not ready.
 * Hiding for that first measurement frame avoids painting across both panes.
 */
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
