import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  getWorkspaceSplitBounds,
  selectWorkspaceLayout,
  workspaceSplitLeftWidthForRatio,
  workspaceSplitRatioForLeftWidth,
} from '../ui/features/workspace/tabs/model/selectWorkspaceLayout.js';
import type { WorkspaceTabsState } from '../ui/entities/workspace-tab/model/state.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const workspaceRuntime = read('../ui/app/console/composition/runtime/useConsoleWorkspaceRuntime.ts');
const model = read('../ui/features/workspace/tabs/model/selectWorkspaceLayout.ts');
const runtime = read('../ui/features/workspace/tabs/runtime/useWorkspaceSplit.ts');
const layout = read('../ui/features/workspace/hooks/useWorkspaceLayout.ts');
const publicPort = read('../ui/features/workspace/public.ts');

const tabs = {
  tabs: [
    { id: 'chat', kind: 'chat' as const, title: 'Chat', sessionId: null, threadId: null, harnessId: null, selectedModelId: null },
    { id: 'file', kind: 'markdown' as const, title: 'Notes', path: '/notes.md', threadId: 'thread-1', content: '', savedContent: '', metadata: null },
  ],
  activeId: 'chat',
};

test('workspace split selection preserves empty, side, and bounded geometry rules', () => {
  const empty = selectWorkspaceLayout({ ...tabs, activeId: '' }, null);
  assert.equal(empty.activeWorkspaceTab, null);
  assert.equal(empty.primaryWorkspaceTab, null);
  assert.equal(empty.hasWorkspaceSplit, false);

  const left = selectWorkspaceLayout(tabs, { tabId: 'file', side: 'left' });
  assert.equal(left.primaryWorkspaceTab?.id, 'chat');
  assert.equal(left.physicalLeftWorkspaceTab?.id, 'file');
  assert.equal(left.hasWorkspaceSplit, true);

  const right = selectWorkspaceLayout(tabs, { tabId: 'file', side: 'right' });
  assert.equal(right.physicalLeftWorkspaceTab?.id, 'chat');

  const bounds = getWorkspaceSplitBounds(300);
  assert.deepEqual(bounds, { min: 149, max: 150 });
  assert.equal(workspaceSplitLeftWidthForRatio(300, 0.5, bounds), 150);
  assert.equal(workspaceSplitRatioForLeftWidth(300, 150, bounds), 150 / 299);
});

test('a Goal tab retains a legacy Plan identity without changing workspace layout', () => {
  const goalTab: WorkspaceTabsState = {
    tabs: [{
      id: 'goal',
      kind: 'goal' as const,
      title: 'Authentication',
      goalId: 'goal-auth',
      planId: 'plan-auth',
      view: 'runs' as const,
    }],
    activeId: 'goal',
  };
  const active = selectWorkspaceLayout(goalTab, null).activeWorkspaceTab;
  assert.equal(active?.kind, 'goal');
  assert.equal(active?.planId, 'plan-auth');
});

test('workspace split runtime owns derivation, observer cleanup, and split reconciliation', () => {
  assert.match(workspaceRuntime, /useWorkspaceLayout/);
  assert.match(workspaceRuntime, /const layout = useWorkspaceLayout\(\{[\s\S]*?hasActiveThread: activeThread !== null,[\s\S]*?isLive: root\.routeState\.isLive,[\s\S]*?workspaceTabs: tabs\.workspaceTabs,/);
  assert.match(layout, /const split = useWorkspaceSplit\(\{[\s\S]*?actions: \{[\s\S]*?setContainerWidth: setWorkspaceSplitContainerWidth,[\s\S]*?setLeftRatio: setWorkspaceSplitLeftRatio,[\s\S]*?setSplit: setWorkspaceSplit,[\s\S]*?state: \{[\s\S]*?containerWidth: workspaceSplitContainerWidth,[\s\S]*?leftRatio: workspaceSplitLeftRatio,[\s\S]*?split: workspaceSplit,[\s\S]*?tabs: workspaceTabs,/);
  assert.doesNotMatch(workspaceRuntime, /new ResizeObserver/);
  assert.doesNotMatch(workspaceRuntime, /const hasActiveWorkspaceTab = workspaceTabs\.activeId/);
  assert.match(publicPort, /useWorkspaceSplit/);
  assert.match(runtime, /const observer = new ResizeObserver\(synchronize\);[\s\S]*?observer\.observe\(container\);[\s\S]*?return \(\) => observer\.disconnect\(\);/);
  assert.match(runtime, /if \(!selection\.hasWorkspaceSplit \|\| !container\) \{[\s\S]*?setContainerWidth\(0\);[\s\S]*?setLeftRatio\(null\);/);
  assert.match(runtime, /if \(split && \(!selection\.splitWorkspaceTab \|\| selection\.primaryWorkspaceTabs\.length === 0\)\) \{[\s\S]*?setSplit\(null\);/);
  assert.doesNotMatch(model, /console\//);
  assert.doesNotMatch(runtime, /console\//);
});
