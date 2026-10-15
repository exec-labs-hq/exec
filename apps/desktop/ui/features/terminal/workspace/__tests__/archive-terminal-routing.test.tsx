import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { usePromptDestination } from '../../../conversations/composer/hooks/usePromptDestination.js';
import { findTerminalAgentTab, terminalPromptSlotId } from '../../model/prompt.js';
import { useTerminalTabCommands } from '../useTerminalTabCommands.js';

vi.mock('../../runtime/terminalRuntime.js', () => ({ createTerminalSessionId: () => 'new-slot' }));
const agent = { id: 'antigravity', name: 'Antigravity', icon: 'antigravity' };
function tab(slotId: string, pausedByArchive?: true): TerminalWorkspaceTab {
  return {
    id: slotId,
    kind: 'terminal',
    title: agent.name,
    threadId: '42',
    slotId,
    cwd: '/repo',
    pausedByArchive,
    launch: { kind: 'agent', agentId: agent.id, agentName: agent.name, icon: agent.icon },
  };
}

test('archived terminal tabs are absent from agent lookup and composer destinations', () => {
  const archived = tab('archived', true);
  const active = tab('active');
  expect(findTerminalAgentTab([archived], '42', agent.id)).toBeNull();
  expect(findTerminalAgentTab([archived, active], '42', agent.id)).toBe(active);
  const destinations = usePromptDestination({
    activeThreadId: '42',
    composerOwnerTab: archived,
    untitledConversationTitle: 'New chat',
    hasMultipleConversations: false,
    openDocuments: [],
    selectedDocumentTabId: null,
    releaseCanvasPin: vi.fn(),
    visibleDocuments: [],
    centreWorkspaceTabs: [archived],
    workspaceTabs: [archived, active],
    pinnedTerminalTabId: archived.id,
    setPinnedDocumentTabId: vi.fn(),
    setPinnedTerminalTabId: vi.fn(),
    openSavedConversation: async () => false,
    createConversation: vi.fn(),
    tabNavigation: { activateWorkspaceTab: vi.fn() },
  });
  expect(destinations?.terminalTabs.map((item) => item.tabId)).toEqual(['active']);
  expect(destinations?.selectedTerminalTabId).toBeNull();
});

test('new prompts keep archived slots intact and deduplicate repeated opens before rendering', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const base = terminalPromptSlotId('42', agent.id);
  const initial: WorkspaceTabsState = {
    activeId: base,
    tabs: [tab(base, true), tab(`${base}:1`, true)],
  };
  let state = initial;
  let commands!: ReturnType<typeof useTerminalTabCommands>;
  function Hook() {
    const [tabs, setTabs] = useState(initial);
    state = tabs;
    commands = useTerminalTabCommands({
      activeThread: null,
      setRouteDirect: vi.fn(),
      setWorkspaceTabs: setTabs,
      workspaceTabs: tabs,
    });
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Hook />));
    await act(async () => {
      const first = commands.openTerminalAgentTab(
        { id: '42', worktreePath: '/repo' },
        agent,
        'Hello',
      );
      const second = commands.openTerminalAgentTab(
        { id: '42', worktreePath: '/repo' },
        agent,
        'Hello',
      );
      expect(first.slotId).toBe(`${base}:2`);
      expect(second).toEqual(first);
    });
    expect(state.tabs).toHaveLength(3);
    expect(state.tabs[0]).toEqual(initial.tabs[0]);
    expect(state.tabs[1]).toEqual(initial.tabs[1]);
    const opened = state.tabs[2]!;
    expect(opened.kind === 'terminal' && opened.pausedByArchive).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
