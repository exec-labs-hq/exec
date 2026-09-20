import { describe, expect, it } from 'vitest';

import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';
import { stripVisibleTabs } from '../delegated-tabs.js';

function chatTab(id: string, delegated: boolean, pinned = false): WorkspaceTab {
  return {
    id,
    kind: 'chat',
    title: id,
    sessionId: `conversation-${id}`,
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: null,
    ...(pinned ? { pinned: true } : {}),
    ...(delegated ? { delegation: { workerId: `worker-${id}`, roleName: 'Investigator' } } : {}),
  } as WorkspaceTab;
}

describe('stripVisibleTabs', () => {
  it('keeps the tabs a person opened themselves', () => {
    const tabs = [chatTab('parent', false), chatTab('notes', false)];

    expect(stripVisibleTabs(tabs, 'parent').map((tab) => tab.id)).toEqual(['parent', 'notes']);
  });

  it('keeps delegated workers out of the strip so two workers cost no tab row', () => {
    const tabs = [chatTab('parent', false), chatTab('w1', true), chatTab('w2', true)];

    expect(stripVisibleTabs(tabs, 'parent').map((tab) => tab.id)).toEqual(['parent']);
  });

  it('shows the worker being read', () => {
    const tabs = [chatTab('parent', false), chatTab('w1', true), chatTab('w2', true)];

    expect(stripVisibleTabs(tabs, 'w2').map((tab) => tab.id)).toEqual(['parent', 'w2']);
  });

  it('honours pinning as the explicit way to keep a worker in the strip', () => {
    const tabs = [chatTab('parent', false), chatTab('w1', true, true), chatTab('w2', true)];

    expect(stripVisibleTabs(tabs, 'parent').map((tab) => tab.id)).toEqual(['parent', 'w1']);
  });

  it('never hides a tab it was not given', () => {
    expect(stripVisibleTabs([], 'missing')).toEqual([]);
  });
});
