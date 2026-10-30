import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { closeTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { workerChatSessionId, type RunView } from '../model/contracts.js';
import { orchestrationRunTree } from '../model/tree.js';
import { workerTerminalTabInput } from './workerTerminalTab.js';
import { pruneOrphanedPlaceholderTabs } from './prunePlaceholderTabs.js';
import { bindWorkerChatTab, openWorkerChatTab } from './workerChatTab.js';

interface UseDelegatedWorkerTabsOptions {
  activeThreadId: string | null;
  orchestrationRunsByThread: ReadonlyMap<string, RunView>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
}

/**
 * Opens a worker's tab in the background once it has something to show: a chat session for a
 * managed worker, a running terminal for a terminal worker. A worker that is still waiting has
 * no tab, because the agents list already says what it waits for.
 */
export function useDelegatedWorkerTabs({
  activeThreadId,
  orchestrationRunsByThread,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
  warmManagedConversationWhenIdle,
  workspaceTabsRef,
}: UseDelegatedWorkerTabsOptions): void {
  const dismissedWorkerIdsRef = useRef<Set<string>>(new Set());
  const admittedWorkerIdsRef = useRef<Set<string>>(new Set());
  const previousThreadIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeThreadId) return;
    if (activeThreadId !== previousThreadIdRef.current) {
      previousThreadIdRef.current = activeThreadId;
      dismissedWorkerIdsRef.current.clear();
      admittedWorkerIdsRef.current.clear();
    }
    const run = orchestrationRunsByThread.get(activeThreadId);
    if (!run) return;
    const rootWorkerId = orchestrationRunTree(run)?.root.worker.id ?? null;
    let cancelled = false;
    setWorkspaceTabs((current) => pruneOrphanedPlaceholderTabs(current, run));

    // Any worker tab that was previously admitted but is no longer present in
    // workspaceTabs was explicitly closed by the user. Do not resurrect it.
    const currentTabs = workspaceTabsRef.current.tabs;
    for (const workerId of admittedWorkerIdsRef.current) {
      const stillPresent = currentTabs.some(
        (t) => (t.kind === 'chat' || t.kind === 'terminal') && t.delegation?.workerId === workerId,
      );
      if (stillPresent) {
        dismissedWorkerIdsRef.current.delete(workerId);
      } else {
        dismissedWorkerIdsRef.current.add(workerId);
      }
    }

    const openMissing = async (): Promise<void> => {
      for (const worker of run.workers) {
        // The durable root belongs to the existing parent chat. It must not
        // create a second hidden "worker" tab when Phase 1 projects it here.
        if (worker.id === rootWorkerId || worker.interfaceMode === 'external' || !worker.harnessId) continue;
        if (dismissedWorkerIdsRef.current.has(worker.id)) continue;
        const harnessId = worker.harnessId;
        // A worker counts as admitted only once it has a tab. Seeing it earlier (still starting,
        // no conversation yet) must not read as "the person closed its tab" on the next snapshot.
        // Which tab a worker gets follows how it runs. A terminal worker's conversation id is only
        // an internal identity, so it must not decide that the worker is a chat.
        const chatSessionId = workerChatSessionId(worker);
        if (chatSessionId) {
          const already = workspaceTabsRef.current.tabs.some(
            (tab) => tab.kind === 'chat' && tab.sessionId === chatSessionId,
          );
          if (already) {
            setWorkspaceTabs((current) => bindWorkerChatTab(current, worker, {
              id: chatSessionId, threadId: run.threadId, harnessId, selectedModelId: worker.modelId,
            }));
            admittedWorkerIdsRef.current.add(worker.id);
            continue;
          }
          try {
            const snapshot = await openHarnessConversation(chatSessionId);
            if (cancelled) return;
            setRestoredConversationSnapshots((current) => ({
              ...current,
              [snapshot.binding.id]: snapshot,
            }));
            setWorkspaceTabs((current) => bindWorkerChatTab(current, worker, snapshot.binding));
            admittedWorkerIdsRef.current.add(worker.id);
            warmManagedConversationWhenIdle(snapshot.binding.id);
          } catch {
            // A worker tab that cannot open yet is retried on the next snapshot.
          }
        } else if (worker.interfaceMode === 'managed') {
          const existing = workspaceTabsRef.current.tabs.some((tab) => (tab.kind === 'chat' || tab.kind === 'terminal')
            && tab.delegation?.workerId === worker.id);
          if (existing) {
            admittedWorkerIdsRef.current.add(worker.id);
            setWorkspaceTabs((current) => openWorkerChatTab(current, worker, run.threadId, false));
          }
        } else if (worker.interfaceMode === 'terminal' && worker.terminalSlotId) {
          const input = workerTerminalTabInput(worker, run.threadId);
          const { slotId, title: displayTitle } = input;
          const tabId = `worker-tab-${worker.id}`;
          admittedWorkerIdsRef.current.add(worker.id);
          const existing = workspaceTabsRef.current.tabs.find(
            (tab): tab is TerminalWorkspaceTab =>
              tab.kind === 'terminal' &&
              (tab.id === tabId || tab.delegation?.workerId === worker.id),
          );
          if (
            existing &&
            existing.slotId === slotId &&
            existing.title === displayTitle &&
            existing.launch?.kind === 'worker' &&
            existing.launch.ptyId === (worker.terminalSlotId ?? null) &&
            existing.workerOutcome?.liveness === worker.liveness &&
            existing.workerOutcome?.failureCode === worker.failureCode &&
            existing.workerOutcome?.report === worker.latestReport &&
            (existing.workerOutcome?.reportSource ?? null) === (worker.latestReportSource ?? null) &&
            (existing.workerOutcome?.reportRevision ?? null) === (worker.latestReportRevision ?? null)
          ) {
            continue;
          }
          setWorkspaceTabs((current) => openTerminalTab(
            withoutStaleChatTab(current, worker.id),
            input,
            { activate: false, tabId },
          ));
        }
      }
    };
    void openMissing();
    return () => {
      cancelled = true;
    };
  }, [orchestrationRunsByThread, activeThreadId]);
}

/** An earlier build opened terminal workers as chats. The terminal tab replaces that leftover. */
function withoutStaleChatTab(state: WorkspaceTabsState, workerId: string): WorkspaceTabsState {
  return state.tabs
    .filter((tab) => tab.kind === 'chat' && tab.delegation?.workerId === workerId)
    .reduce((next, tab) => closeTab(next, tab.id), state);
}
