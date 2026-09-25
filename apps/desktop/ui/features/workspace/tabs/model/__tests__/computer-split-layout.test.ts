import assert from 'node:assert/strict';
import { test } from 'vitest';
import { newComputerTab } from '../../../../../entities/workspace-tab/model/computer-tabs.js';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import {
  selectWorkspaceLayout,
  WORKSPACE_SPLIT_LAYOUTS,
  type WorkspaceSplit,
} from '../selectWorkspaceLayout.js';

test('computer split layout defaults to 0.4 left ratio (60% right mirror split)', () => {
  assert.equal(WORKSPACE_SPLIT_LAYOUTS.computer.defaultLeftRatio, 0.4);
});

test('selectWorkspaceLayout pins 60% right split when computer tab is secondary', () => {
  const computerTab = newComputerTab('Google Chrome');
  const chatTab = {
    id: 'chat:1',
    kind: 'chat' as const,
    title: 'Chat',
    sessionId: 'session-1',
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: null,
  };

  const tabsState: WorkspaceTabsState = {
    tabs: [chatTab, computerTab],
    activeId: chatTab.id,
  };

  const split: WorkspaceSplit = {
    tabId: computerTab.id,
    side: 'right',
  };

  const selection = selectWorkspaceLayout(tabsState, split);

  assert.equal(selection.hasWorkspaceSplit, true);
  assert.equal(selection.splitWorkspaceTab?.id, computerTab.id);
  assert.equal(selection.workspaceSplitDefaultRatio, 0.4);
});

test('browser split layout defaults to 0.4 left ratio (60% right browser split)', () => {
  assert.equal(WORKSPACE_SPLIT_LAYOUTS.browser.defaultLeftRatio, 0.4);
});

test('selectWorkspaceLayout pins 60% right split when browser tab is secondary', () => {
  const browserTab = {
    id: 'browser:1',
    kind: 'browser' as const,
    title: 'Browser',
    url: 'https://example.com',
    webviewLabel: 'browser-1',
  };
  const chatTab = {
    id: 'chat:1',
    kind: 'chat' as const,
    title: 'Chat',
    sessionId: 'session-1',
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: null,
  };

  const tabsState: WorkspaceTabsState = {
    tabs: [chatTab, browserTab],
    activeId: chatTab.id,
  };

  const split: WorkspaceSplit = {
    tabId: browserTab.id,
    side: 'right',
  };

  const selection = selectWorkspaceLayout(tabsState, split);

  assert.equal(selection.hasWorkspaceSplit, true);
  assert.equal(selection.splitWorkspaceTab?.id, browserTab.id);
  assert.equal(selection.workspaceSplitDefaultRatio, 0.4);
});
