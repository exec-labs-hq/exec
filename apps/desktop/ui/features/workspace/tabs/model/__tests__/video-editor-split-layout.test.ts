import assert from 'node:assert/strict';
import { test } from 'vitest';
import { newCanvasTab } from '../../../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import {
  selectWorkspaceLayout,
  VIDEO_EDITOR_SPLIT_LEFT_RATIO,
  WORKSPACE_SPLIT_LAYOUTS,
} from '../selectWorkspaceLayout.js';

const chatTab = {
  id: 'chat:1', kind: 'chat' as const, title: 'Chat', sessionId: 's', threadId: 't', harnessId: 'codex', selectedModelId: null,
};
const project = { projectId: 'cp_1', slug: 'one', threadId: 't', title: 'One' };

function ratioFor(surface?: 'editor'): number {
  const tab = newCanvasTab({ ...project, ...(surface ? { surface } : {}) });
  const tabs: WorkspaceTabsState = { tabs: [chatTab, tab], activeId: chatTab.id };
  return selectWorkspaceLayout(tabs, { tabId: tab.id, side: 'right' }).workspaceSplitDefaultRatio;
}

test('the video editor leaves chat a slimmer column than a canvas does', () => {
  assert.equal(ratioFor('editor'), VIDEO_EDITOR_SPLIT_LEFT_RATIO);
  assert.equal(ratioFor(), WORKSPACE_SPLIT_LAYOUTS.canvas.defaultLeftRatio);
  assert.ok(VIDEO_EDITOR_SPLIT_LEFT_RATIO < WORKSPACE_SPLIT_LAYOUTS.canvas.defaultLeftRatio);
});
