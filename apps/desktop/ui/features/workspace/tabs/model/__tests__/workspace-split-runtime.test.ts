import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  getWorkspaceSplitBounds,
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
