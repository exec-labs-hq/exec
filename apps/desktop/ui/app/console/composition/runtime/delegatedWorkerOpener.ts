import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import { revealTab, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { openTerminalTab } from '../../../../entities/workspace-tab/model/terminal-tabs.js';
import {
  bindWorkerChatTab,
  openWorkerChatTab,
  workerChatSessionId,
  workerTerminalTabInput,
  type WorkerView,
} from '../../../../features/orchestration/public.js';
import { revealWorkspaceSplitTab, type WorkspaceSplit } from '../../../../features/workspace/tabs/public.js';

/**
 * Brings a terminal worker's tab to the front, opening it again when the person had closed it.
 * Only revealing would do nothing for a closed tab, so the click would look dead.
 */
export function openWorkerTerminalTab(
  state: WorkspaceTabsState,
  worker: WorkerView,
  threadId: string,
): WorkspaceTabsState {
  const tabId = `worker-tab-${worker.id}`;
  if (state.tabs.some((tab) => tab.id === tabId)) return revealTab(state, tabId);
  return openTerminalTab(state, workerTerminalTabInput(worker, threadId), { activate: true, tabId });
}

interface OpenDelegatedWorkerInput {
  activeThreadId: string | null;
  openSavedConversation: (input: { conversationId: string }) => Promise<unknown>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
}

/** The one way every surface opens a delegated agent's session: its chat, or its terminal. */
export function delegatedWorkerOpener({
  activeThreadId,
  openSavedConversation,
  setWorkspaceTabs,
  workspaceTabsRef,
  setWorkspaceSplit,
}: OpenDelegatedWorkerInput): (worker: WorkerView) => void {
  return (worker) => {
    // A queued worker has no session or terminal yet, so there is nothing to open.
    if (!activeThreadId || worker.liveness === 'queued' || worker.interfaceMode === 'external') return;
    const harnessId = worker.harnessId;
    const conversationId = workerChatSessionId(worker);
    if (conversationId) {
      void openSavedConversation({ conversationId }).then((opened) => {
        if (opened === false) return;
        setWorkspaceTabs((current) => {
          const bound = current.tabs.find((tab) => tab.kind === 'chat' && tab.sessionId === conversationId && tab.threadId === activeThreadId);
          if (bound?.kind !== 'chat') return current;
          const boundHarnessId = bound.harnessId ?? harnessId;
          if (!boundHarnessId) return current;
          return bindWorkerChatTab(current, worker, { id: conversationId, threadId: activeThreadId,
            harnessId: boundHarnessId, selectedModelId: bound.selectedModelId });
        });
      });
      return;
    }
    if (!harnessId) return;
    const existing = workspaceTabsRef.current.tabs.find((tab) => (tab.kind === 'chat' || tab.kind === 'terminal') && tab.delegation?.workerId === worker.id);
    if (existing) {
      setWorkspaceSplit((current) => revealWorkspaceSplitTab(current, workspaceTabsRef.current, existing.id));
    }
    if (worker.interfaceMode === 'managed') {
      setWorkspaceTabs((current) => openWorkerChatTab(current, worker, activeThreadId));
      return;
    }
    setWorkspaceTabs((current) => openWorkerTerminalTab(current, worker, activeThreadId));
  };
}
