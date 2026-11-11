import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { WorkerTabParentLink } from '../../../orchestration/public.js';
import { WorkspaceScreen } from '../../../workspace/screens/WorkspaceScreen.js';
import { selectWorkspaceLayout, type WorkspaceSplit } from '../../../workspace/tabs/model/selectWorkspaceLayout.js';
import { useOpenSavedConversation } from '../useOpenSavedConversation.js';

const openHarnessConversation = vi.fn();
vi.mock('../../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: (id: string) => openHarnessConversation(id),
}));
const thread: Thread = { id: 'thread-1', repositoryId: 'repo-1', title: 'Workspace', branch: 'main',
  worktreePath: '/workspace', state: 'active', lastActive: 0, pinned: false, createdAt: 0, updatedAt: 0 };
const chat = (id: string): ChatWorkspaceTab => ({ id, kind: 'chat', title: id,
  sessionId: id, threadId: thread.id, harnessId: 'opencode', selectedModelId: null });
const snapshot: HarnessConversationSnapshot = { binding: {
  id: 'parent', threadId: thread.id, title: 'parent', harnessId: 'opencode', nativeSessionId: null,
  selectedModelId: null, adapterVersion: null, state: 'working', lastSequence: 0, createdAt: 0, updatedAt: 0,
}, items: [], turns: [] };
const probe = { warm: vi.fn(), error: vi.fn(), open: async () => false, owner: { current: thread.id as string | null },
  tabs: { tabs: [], activeId: '' } as WorkspaceTabsState, split: null as WorkspaceSplit | null };

function Harness({ initialSplit = null, parentPresent = true, task = null }: {
  initialSplit?: WorkspaceSplit | null; parentPresent?: boolean; task?: string | null;
}): React.JSX.Element {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({
    tabs: [chat('worker'), ...(parentPresent ? [chat('parent')] : []), chat('other')], activeId: 'worker',
  });
  const [split, setSplit] = useState(initialSplit);
  const [activeTask, setActiveTask] = useState(task);
  const ref = useRef(tabs);
  ref.current = tabs;
  const [, setSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  const { openSavedConversation } = useOpenSavedConversation({ activeThread: thread,
    activeThreadIdRef: probe.owner, setRepositoryFlowError: probe.error,
    setRestoredConversationSnapshots: setSnapshots, setRouteDirect: () => {}, setWorkspaceTabs: setTabs,
    workspaceTabsRef: ref, setWorkspaceSplit: setSplit, setActiveTaskConversationId: setActiveTask,
    warmManagedConversationWhenIdle: probe.warm,
  });
  probe.open = () => openSavedConversation({ conversationId: 'parent' });
  probe.tabs = tabs;
  probe.split = split;
  const layout = selectWorkspaceLayout(tabs, split);
  const content = (tab: ChatWorkspaceTab | null) => <div aria-label={`Conversation ${tab?.id}`}>{tab?.title}</div>;
  return <>
    <WorkerTabParentLink parentTitle="parent" active onOpenParent={() => { void probe.open(); }} />
    <WorkspaceScreen isLive activeThreadId={thread.id} activeTaskConversationId={activeTask}
      hasActiveThread activeWorkspaceTabId={tabs.activeId}
      split={layout.hasWorkspaceSplit ? { side: split!.side, containerRef: { current: null }, gridTemplateColumns: null,
        primary: { id: layout.primaryWorkspaceTab!.id, renderTabStrip: () => null,
          renderContent: () => content(layout.primaryWorkspaceTab as ChatWorkspaceTab) },
        secondary: { id: layout.splitWorkspaceTab!.id, renderTabStrip: () => null,
          renderContent: () => content(layout.splitWorkspaceTab as ChatWorkspaceTab) },
        renderPrimaryChrome: () => null, renderDivider: () => null,
      } : null}
      renderTaskChat={() => <div>Task overlay</div>}
      renderActiveWorkspaceTab={() => content(layout.activeWorkspaceTab as ChatWorkspaceTab)}
      renderEmptyWorkspace={() => null} renderErrorBoundary={(_, child) => child} />
  </>;
}

describe('open parent navigation', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    probe.owner.current = thread.id;
    probe.warm.mockReset(); probe.error.mockReset(); openHarnessConversation.mockReset();
    openHarnessConversation.mockRejectedValue(new Error('history temporarily unavailable'));
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
  const clickParent = async () => { await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open parent parent"]')!.click()); };

  it('validates native ownership before revealing an already open parent and retains its cached tab', async () => {
    let resolve!: (value: HarnessConversationSnapshot) => void;
    openHarnessConversation.mockReturnValue(new Promise<HarnessConversationSnapshot>(done => { resolve = done; }));
    await act(async () => root.render(<Harness />));
    const cachedParent = probe.tabs.tabs.find(tab => tab.id === 'parent');
    await clickParent();
    expect(openHarnessConversation).toHaveBeenCalledWith('parent');
    expect(host.querySelector('[aria-label="Conversation parent"]')).toBeNull();
    expect(host.querySelector('[aria-label="Conversation worker"]')).not.toBeNull();
    await act(async () => resolve({ ...snapshot, binding: { ...snapshot.binding, title: 'Refreshed metadata' } }));
    expect(host.querySelector('[aria-label="Conversation parent"]')?.textContent).toBe('parent');
    expect(probe.tabs.tabs.find(tab => tab.id === 'parent')).toBe(cachedParent);
    expect(probe.tabs.tabs.filter(tab => tab.id === 'parent')).toHaveLength(1);
    expect(probe.warm).toHaveBeenCalledWith('parent');
    expect(probe.error).not.toHaveBeenCalled();
  });

  it('keeps the cached parent hidden when native ownership cannot be verified', async () => {
    await act(async () => root.render(<Harness />));
    const cachedParent = probe.tabs.tabs.find(tab => tab.id === 'parent');
    await clickParent();
    expect(openHarnessConversation).toHaveBeenCalledWith('parent');
    expect(host.querySelector('[aria-label="Conversation parent"]')).toBeNull();
    expect(host.querySelector('[aria-label="Conversation worker"]')).not.toBeNull();
    expect(probe.tabs.tabs.find(tab => tab.id === 'parent')).toBe(cachedParent);
    expect(probe.warm).not.toHaveBeenCalled();
    expect(probe.error).toHaveBeenCalledWith('Conversation history could not be loaded. Try again.');
  });

  it.each(['left', 'right'] as const)('reveals the parent in its %s split without closing the other pane', async (side) => {
    openHarnessConversation.mockResolvedValue(snapshot);
    await act(async () => root.render(<Harness initialSplit={{ side, tabId: 'other', tabIds: ['other', 'parent'] }} />));
    await clickParent();
    expect(probe.split?.tabId).toBe('parent');
    expect(host.querySelector('[aria-label="Conversation parent"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Conversation worker"]')).not.toBeNull();
  });

  it('leaves the task overlay to display the selected parent', async () => {
    openHarnessConversation.mockResolvedValue(snapshot);
    await act(async () => root.render(<Harness task="task-chat" />));
    await clickParent();
    expect(host.textContent).not.toContain('Task overlay');
    expect(host.querySelector('[aria-label="Conversation parent"]')).not.toBeNull();
  });

  it('restores a parent that is no longer open', async () => {
    openHarnessConversation.mockResolvedValue(snapshot);
    await act(async () => root.render(<Harness parentPresent={false} />));
    await clickParent();
    expect(openHarnessConversation).toHaveBeenCalledWith('parent');
    expect(host.querySelector('[aria-label="Conversation parent"]')).not.toBeNull();
  });

  it('does not insert a late parent restore into a different workspace', async () => {
    let resolve!: (snapshot: HarnessConversationSnapshot) => void;
    openHarnessConversation.mockReturnValue(new Promise<HarnessConversationSnapshot>((done) => { resolve = done; }));
    await act(async () => root.render(<Harness parentPresent={false} />));
    let opening!: Promise<boolean>;
    await act(async () => { opening = probe.open(); });
    probe.owner.current = 'thread-2';
    await act(async () => { resolve(snapshot); await opening; });
    expect(probe.tabs.tabs.some((tab) => tab.id === 'parent')).toBe(false);
    expect(probe.warm).not.toHaveBeenCalled();
  });
});
