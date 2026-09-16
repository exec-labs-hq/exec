import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { bindChatThread } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { activateTab, type WorkspaceTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

interface UseActiveChatThreadBindingOptions {
  activeThread: Thread | null;
  activeWorkspaceTab: WorkspaceTab | null;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** A thread owns its chat tabs, so selecting another thread never retargets a session. */
export function useActiveChatThreadBinding({
  activeThread,
  activeWorkspaceTab,
  setWorkspaceTabs,
}: UseActiveChatThreadBindingOptions): void {
  useEffect(() => {
    if (!activeThread || activeWorkspaceTab?.kind !== 'chat') return;
    if (activeWorkspaceTab.threadId === null) {
      setWorkspaceTabs((current) => bindChatThread(current, activeWorkspaceTab.id, activeThread.id));
      return;
    }
    if (activeWorkspaceTab.threadId === activeThread.id) return;
    setWorkspaceTabs((current) => {
      const existing = [...current.tabs].reverse().find(
        (tab) => tab.kind === 'chat' && tab.threadId === activeThread.id,
      );
      // No conversation for this worktree yet: show its empty workspace, which
      // asks for the first message, rather than a pre-made blank chat tab.
      return existing ? activateTab(current, existing.id) : { ...current, activeId: '' };
    });
  }, [activeThread?.id, activeWorkspaceTab?.id, activeWorkspaceTab?.kind === 'chat' ? activeWorkspaceTab.threadId : null]);
}
