import type { WorkspaceTabsState } from './state.js';
import type { GoalTabView, GoalWorkspaceTab } from './types.js';

// Goal tabs are only restored from saved workspaces now: the Plan Board opens
// plan files instead, so nothing creates a new Goal tab.

/** Persist the selected Goal view without changing a Goal's durable identity. */
export function setGoalTabView(
  state: WorkspaceTabsState,
  tabId: string,
  view: GoalTabView,
): WorkspaceTabsState {
  const tab = state.tabs.find(
    (candidate): candidate is GoalWorkspaceTab => candidate.id === tabId && candidate.kind === 'goal',
  );
  const resolvedView = view === 'plan' ? 'runs' : view;
  if (!tab || tab.view === resolvedView) return state;
  return {
    ...state,
    tabs: state.tabs.map((candidate) => candidate.id === tabId ? { ...candidate, view: resolvedView } : candidate),
  };
}
