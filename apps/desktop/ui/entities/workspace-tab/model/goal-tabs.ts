import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { GoalTabView, GoalWorkspaceTab } from './types.js';

function updateGoalTab(
  state: WorkspaceTabsState,
  tab: GoalWorkspaceTab,
  input: { title: string; planId: string | null; view?: GoalTabView },
): WorkspaceTabsState {
  const title = input.title.trim() || tab.title;
  const planId = input.planId;
  const view = (input.view ?? tab.view) === 'plan' ? 'runs' : (input.view ?? tab.view);
  const unchanged = title === tab.title && planId === tab.planId && view === tab.view;
  return {
    tabs: unchanged
      ? state.tabs
      : state.tabs.map((candidate) => candidate.id === tab.id ? { ...candidate, title, planId, view } : candidate),
    activeId: tab.id,
  };
}

/** Open or focus one Goal. A durable Goal id has exactly one tab in a workspace. */
export function openGoalTab(
  state: WorkspaceTabsState,
  input: { goalId: string; planId: string | null; title: string; view?: GoalTabView },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab): tab is GoalWorkspaceTab => tab.kind === 'goal' && tab.goalId === input.goalId,
  );
  if (existing) return updateGoalTab(state, existing, input);

  const tab: GoalWorkspaceTab = {
    id: createWorkspaceTabId('goal'),
    kind: 'goal',
    goalId: input.goalId,
    planId: input.planId,
    title: input.title.trim() || 'Untitled goal',
    view: input.view === 'plan' ? 'runs' : (input.view ?? 'runs'),
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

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
