import { expect, test } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import { selectWorkspaceLayout, type WorkspaceSplit } from '../selectWorkspaceLayout.js';

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const notes = { id: 'md-1', kind: 'markdown', title: 'Notes' } as WorkspaceTab;
const browser = (id: string): WorkspaceTab =>
  ({ id, kind: 'browser', title: id, url: 'https://www.google.com', webviewLabel: id }) as WorkspaceTab;

const tabs: WorkspaceTabsState = {
  tabs: [chat, browser('b-1'), notes, browser('b-2')],
  activeId: chat.id,
};

test('every browser tab lives in the right pane, and the left pane keeps the rest', () => {
  const split: WorkspaceSplit = { tabId: 'b-2', side: 'right', group: 'browser' };
  const layout = selectWorkspaceLayout(tabs, split);

  expect(layout.splitWorkspaceTabs.map((tab) => tab.id)).toEqual(['b-1', 'b-2']);
  expect(layout.splitWorkspaceTab?.id).toBe('b-2');
  expect(layout.primaryWorkspaceTabs.map((tab) => tab.id)).toEqual(['chat-1', 'md-1']);
  expect(layout.primaryWorkspaceTab?.id).toBe('chat-1');
  expect(layout.hasWorkspaceSplit).toBe(true);
});

test('closing the shown browser tab shows another one instead of closing the pane', () => {
  const afterClose: WorkspaceTabsState = { tabs: [chat, browser('b-1'), notes], activeId: chat.id };
  const layout = selectWorkspaceLayout(afterClose, { tabId: 'b-2', side: 'right', group: 'browser' });

  expect(layout.splitWorkspaceTab?.id).toBe('b-1');
  expect(layout.hasWorkspaceSplit).toBe(true);
});

test('the pane closes with its last browser tab, and other splits stay single', () => {
  const noBrowsers: WorkspaceTabsState = { tabs: [chat, notes], activeId: chat.id };
  expect(selectWorkspaceLayout(noBrowsers, { tabId: 'b-2', side: 'right', group: 'browser' }).splitWorkspaceTab).toBeNull();

  const markdownSplit = selectWorkspaceLayout(tabs, { tabId: 'md-1', side: 'right' });
  expect(markdownSplit.splitWorkspaceTabs.map((tab) => tab.id)).toEqual(['md-1']);
  expect(markdownSplit.primaryWorkspaceTabs.map((tab) => tab.id)).toEqual(['chat-1', 'b-1', 'b-2']);
});
