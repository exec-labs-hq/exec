/**
 * Pure workspace composer placement policy.
 *
 * The composer is one persistent control, never a child of either split pane.
 */
interface ComposerEligibleTab {
  id: string;
  kind: string;
  sessionId?: string | null;
  delegation?: { workerId: string };
}

export interface WorkspaceComposerDockInsets {
  left: number;
  right: number;
}

export const INELIGIBLE_WORKSPACE_COMPOSER_KINDS = new Set([
  'terminal',
  'browser',
  'computer',
  'output',
  'artifact',
]);

export function isComposerEligibleTabKind(kind: string | undefined | null): boolean {
  return typeof kind === 'string' && !INELIGIBLE_WORKSPACE_COMPOSER_KINDS.has(kind);
}

/** Selects the visible pane that owns the one composer. */
export function resolveWorkspaceComposerOwner<T extends ComposerEligibleTab>(
  visibleTabs: readonly (T | null)[],
  activeTab: T | null,
  preferredTab: T | null,
): T | null {
  const eligible = visibleTabs.filter(
    (tab): tab is T => tab !== null && isComposerEligibleTabKind(tab.kind)
      && !(tab.kind === 'chat' && tab.delegation && !tab.sessionId),
  );
  const preferredOwners = eligible.filter((tab) => tab.kind !== 'canvas');
  const owners = preferredOwners.length > 0 ? preferredOwners : eligible;
  if (preferredTab && owners.some((tab) => tab.id === preferredTab.id)) return preferredTab;
  if (activeTab && owners.some((tab) => tab.id === activeTab.id)) return activeTab;
  return owners[0] ?? null;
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
