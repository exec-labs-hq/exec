import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  getProtectedChatSplitBounds,
  getWorkspaceSplitBounds,
  workspaceSplitGridColumns,
  selectWorkspaceLayout,
  workspaceSplitLeftWidthForRatio,
  workspaceSplitRatioForLeftWidth,
} from '../selectWorkspaceLayout.js';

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

test('protected chat bounds flip with the split side', () => {
  assert.deepEqual(getProtectedChatSplitBounds(1000, 400, 'right'), { min: 400, max: 759 });
  assert.deepEqual(getProtectedChatSplitBounds(1000, 400, 'left'), { min: 240, max: 599 });
  // A window too narrow for both panes degrades to the pane minimum instead of inverting.
  assert.deepEqual(getProtectedChatSplitBounds(500, 400, 'left'), { min: 240, max: 240 });
});

test('split grid tracks protect chat on the side it occupies', () => {
  const bounds = { min: 240, max: 599 };
  assert.equal(workspaceSplitGridColumns('right', 500, bounds, 400), 'minmax(240px, 500px) 1px minmax(0, 1fr)');
  assert.equal(workspaceSplitGridColumns('left', 500, bounds, 400), 'minmax(240px, 500px) 1px minmax(400px, 1fr)');
  assert.equal(workspaceSplitGridColumns('left', 500, bounds, null), 'minmax(240px, 500px) 1px minmax(0, 1fr)');
});
