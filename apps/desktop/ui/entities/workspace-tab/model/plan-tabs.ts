import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { PlanWorkspaceTab } from './types.js';

/** Open or focus one plan. A plan id has exactly one tab in a workspace. */
export function openPlanTab(
  state: WorkspaceTabsState,
  input: { planId: string; title: string },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab): tab is PlanWorkspaceTab => tab.kind === 'plan' && tab.planId === input.planId,
  );
  if (existing) {
    const title = input.title.trim() || existing.title;
    const tabs = title === existing.title
      ? state.tabs
      : state.tabs.map((tab) => tab.id === existing.id ? { ...tab, title } : tab);
    return { tabs, activeId: existing.id };
  }
  const tab: PlanWorkspaceTab = {
    id: createWorkspaceTabId('plan'),
    kind: 'plan',
    planId: input.planId,
    title: input.title.trim() || 'Untitled plan',
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}
