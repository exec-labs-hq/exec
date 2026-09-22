import { describe, expect, it } from 'vitest';

import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';
import { stripVisibleTabs } from '../delegated-tabs.js';

function chatTab(id: string, delegated: boolean, pinned = false, revealed = false): WorkspaceTab {
  return {
    id,
    kind: 'chat',
    title: id,
    sessionId: `conversation-${id}`,
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: null,
    ...(pinned ? { pinned: true } : {}),
    ...(revealed ? { revealed: true } : {}),
    ...(delegated ? { delegation: { workerId: `worker-${id}`, roleName: 'Investigator' } } : {}),
  } as WorkspaceTab;
}

describe('stripVisibleTabs', () => {
  it('keeps the tabs a person opened themselves', () => {
    const tabs = [chatTab('parent', false), chatTab('notes', false)];

    expect(stripVisibleTabs(tabs, 'parent').map((tab) => tab.id)).toEqual(['parent', 'notes']);
  });

  it('keeps all workspace tabs visible in the single view panel including delegated workers', () => {
    const tabs = [chatTab('parent', false), chatTab('w1', true), chatTab('w2', true)];

    expect(stripVisibleTabs(tabs, 'parent').map((tab) => tab.id)).toEqual(['parent', 'w1', 'w2']);
  });

  it('keeps every worker the person has opened, so two workers coexist', () => {
    const tabs = [
      chatTab('parent', false),
      chatTab('w1', true, false, true),
      chatTab('w2', true, false, true),
    ];

    // Reading w2 while both are revealed keeps the pair side by side.
    expect(stripVisibleTabs(tabs, 'w2').map((tab) => tab.id)).toEqual(['parent', 'w1', 'w2']);
  });

  it('never hides a tab it was not given', () => {
    expect(stripVisibleTabs([], 'missing')).toEqual([]);
  });

  it('keeps tab closing predictable without hidden tabs resurrecting in the background', () => {
    const tabs = [
      chatTab('parent', false),
      chatTab('w1', true),
      chatTab('w2', true),
    ];
    let state = { tabs, activeId: 'w1' };

    // All tabs are visible in the strip
    expect(stripVisibleTabs(state.tabs, state.activeId).map((t) => t.id)).toEqual(['parent', 'w1', 'w2']);

    // Closing w1 cleanly switches to w2 without any hidden background tabs popping up
    state = {
      tabs: state.tabs.filter((t) => t.id !== 'w1'),
      activeId: 'w2',
    };
    expect(stripVisibleTabs(state.tabs, state.activeId).map((t) => t.id)).toEqual(['parent', 'w2']);
  });
});
