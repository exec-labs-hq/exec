import assert from 'node:assert/strict';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { setGoalTabView } from '../goal-tabs.js';
import type { WorkspaceTabsState } from '../state.js';
import { test } from 'vitest';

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

test('a restored Goal tab persists view changes by tab id, and the retired Plan view maps to Activity', () => {
  let state: WorkspaceTabsState = {
    tabs: [{ id: 'goal-tab-1', kind: 'goal', goalId: 'goal-auth', planId: 'plan-auth', title: 'Authentication', view: 'runs' }],
    activeId: 'goal-tab-1',
  };
  state = setGoalTabView(state, 'goal-tab-1', 'changes');
  assert.equal(state.tabs[0]?.kind === 'goal' && state.tabs[0].view, 'changes');

  state = setGoalTabView(state, 'goal-tab-1', 'plan');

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
