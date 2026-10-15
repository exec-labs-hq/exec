import { expect, test } from 'vitest';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { selectWorkspaceLayout, workspaceSplitLeftWidthForRatio } from '../selectWorkspaceLayout.js';
import { stripVisibleTabs } from '../delegated-tabs.js';

const canvas = (id: string): CanvasWorkspaceTab => ({ id, kind: 'canvas', title: id,
  projectId: `project-${id}`, slug: id, threadId: 'thread-1', pageId: null });
const chat = { id: 'chat', kind: 'chat' as const, title: 'Chat', sessionId: null,
  threadId: 'thread-1', harnessId: null, selectedModelId: null };
const browser = { id: 'browser', kind: 'browser' as const, title: 'Browser', url: '', webviewLabel: 'browser' };
const state: WorkspaceTabsState = { tabs: [chat, canvas('c1'), browser, canvas('c2')], activeId: chat.id };

test('canvas and browser tabs share the split pane strip in tab order', () => {
  const layout = selectWorkspaceLayout(state, { tabId: 'c2', side: 'right', group: 'canvas' });
  expect(layout.splitWorkspaceTabs.map(tab => tab.id)).toEqual(['c1', 'browser', 'c2']);
  expect(layout.primaryWorkspaceTabs.map(tab => tab.id)).toEqual(['chat']);
  expect(stripVisibleTabs(layout.splitWorkspaceTabs, 'c2').map(tab => tab.id)).toEqual(['c1', 'browser', 'c2']);
  expect(layout.splitWorkspaceTab?.id).toBe('c2');
  expect(layout.workspaceSplitDefaultRatio).toBe(0.38);
  expect(workspaceSplitLeftWidthForRatio(1001, layout.workspaceSplitDefaultRatio)).toBe(380);
});

test('closing the shown canvas falls back within the split group and closing its last tab releases the split', () => {
  const afterClose: WorkspaceTabsState = { tabs: [chat, canvas('c1')], activeId: chat.id };
  expect(selectWorkspaceLayout(afterClose, { tabId: 'c2', side: 'right', group: 'canvas' }).splitWorkspaceTab?.id).toBe('c1');
  const empty: WorkspaceTabsState = { tabs: [chat], activeId: chat.id };
  const layout = selectWorkspaceLayout(empty, { tabId: 'c1', side: 'right', group: 'canvas' });
  expect(layout.splitWorkspaceTab).toBeNull();
  expect(layout.hasWorkspaceSplit).toBe(false);
});

test('manual left placement preserves its chosen side and opening browser keeps canvas tabs in the split pane', () => {
  const left = selectWorkspaceLayout(state, { tabId: 'c1', side: 'left', group: 'canvas' });
  expect(left.physicalLeftWorkspaceTab?.id).toBe('c1');
  const existing = selectWorkspaceLayout(state, { tabId: 'browser', side: 'right', group: 'browser' });
  expect(existing.splitWorkspaceTabs.map(tab => tab.id)).toEqual(['c1', 'browser', 'c2']);
  expect(existing.primaryWorkspaceTabs.map(tab => tab.id)).toEqual(['chat']);
  expect(existing.workspaceSplitDefaultRatio).toBe(0.4);
});
