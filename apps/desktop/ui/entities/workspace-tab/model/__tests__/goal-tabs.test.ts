import assert from 'node:assert/strict';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { openGoalTab, setGoalTabView } from '../goal-tabs.js';
import type { WorkspaceTabsState } from '../state.js';
import { test } from 'vitest';

test('goals are first-class tabs deduplicated by Goal identity', () => {
  let state: WorkspaceTabsState = { tabs: [], activeId: '' };
  state = openGoalTab(state, {
    goalId: 'goal-auth', planId: 'plan-auth', title: 'Authentication',
  });
  const goalTabId = state.activeId;

  state = openGoalTab(state, {
    goalId: 'goal-auth', planId: 'plan-auth', title: 'Renamed remotely',
  });

  assert.equal(state.activeId, goalTabId);
  assert.equal(state.tabs.filter((tab) => tab.kind === 'goal').length, 1);
  const goal = state.tabs.find((tab) => tab.id === goalTabId);
  assert.ok(goal?.kind === 'goal');
  assert.equal(goal.goalId, 'goal-auth');
  assert.equal(goal.planId, 'plan-auth');
  assert.equal(goal.title, 'Renamed remotely');
});

test('a stale v1 Plan tab is discarded instead of manufacturing a Goal tab', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1,
    activeId: 'plan-tab-1',
    tabs: [{
      id: 'plan-tab-1',
      kind: 'plan',
      title: 'Migration Plan',
      planId: 'plan-xyz',
    }],
  }));

  assert.ok(restored);
  assert.deepEqual(restored.tabs, []);
  assert.equal(restored.activeId, '');
});

test('opening an existing Goal honors an explicit view and view changes persist by tab id', () => {
  let state: WorkspaceTabsState = { tabs: [], activeId: '' };
  state = openGoalTab(state, { goalId: 'goal-auth', planId: 'plan-auth', title: 'Authentication' });
  const tabId = state.activeId;
  state = openGoalTab(state, {
    goalId: 'goal-auth', planId: 'plan-auth', title: 'Authentication', view: 'changes',
  });
  state = setGoalTabView(state, tabId, 'plan');

  const tab = state.tabs[0];
  assert.ok(tab?.kind === 'goal');
  assert.equal(tab.view, 'runs');
});

test('a persisted Goal Plan view migrates to the Activity view', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1,
    activeId: 'goal-tab-1',
    tabs: [{
      id: 'goal-tab-1',
      kind: 'goal',
      title: 'Migration Goal',
      goalId: 'goal-xyz',
      planId: 'plan-xyz',
      view: 'plan',
    }],
  }));

  assert.equal(restored?.tabs[0]?.kind, 'goal');
  assert.equal(restored?.tabs[0]?.kind === 'goal' ? restored.tabs[0].view : null, 'runs');
});
