import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import type { RunView } from '../model/contracts.js';

interface UseDelegatedWorkerTabsOptions {
  activeThreadId: string | null;
  orchestrationRunsByThread: ReadonlyMap<string, RunView>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
}

/** Opens admitted worker conversations as background ordinary chat tabs. */
export function useDelegatedWorkerTabs({
  activeThreadId,
  orchestrationRunsByThread,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
  warmManagedConversationWhenIdle,
  workspaceTabsRef,
}: UseDelegatedWorkerTabsOptions): void {
  useEffect(() => {
    if (!activeThreadId) return;
    const run = orchestrationRunsByThread.get(activeThreadId);
    if (!run) return;
    let cancelled = false;
    const openMissing = async (): Promise<void> => {
      for (const worker of run.workers) {
        if (worker.conversationId) {
          const already = workspaceTabsRef.current.tabs.some(
            (tab) => tab.kind === 'chat' && tab.sessionId === worker.conversationId,
          );
          if (already) continue;
          try {
            const snapshot = await openHarnessConversation(worker.conversationId);
            if (cancelled) return;
            setRestoredConversationSnapshots((current) => ({
              ...current,
              [snapshot.binding.id]: snapshot,
            }));
            setWorkspaceTabs((current) => {
              // Remove temporary queued tab for this worker if one was created
              const filtered = {
                ...current,
                tabs: current.tabs.filter((t) => t.id !== `worker-tab-${worker.id}`),
              };
              return openStoredChatTab(
                filtered,
                {
                  id: snapshot.binding.id,
                  threadId: snapshot.binding.threadId,
                  title: worker.title,
                  harnessId: snapshot.binding.harnessId,
                  selectedModelId: snapshot.binding.selectedModelId,
                  delegation: { workerId: worker.id, roleName: worker.roleName },
                },
                { activate: false },
              );
            });
            warmManagedConversationWhenIdle(snapshot.binding.id);
          } catch {
            // A worker tab that cannot open yet is retried on the next snapshot.
          }
        } else if (worker.interfaceMode === 'terminal' || worker.liveness === 'queued') {
          const slotId = worker.terminalSlotId ?? `queued-${worker.id}`;
          const tabId = `worker-tab-${worker.id}`;
          const displayTitle = worker.liveness === 'queued' ? `${worker.title} (Queued)` : worker.title;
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
            existing.workerOutcome?.report === worker.latestReport
          ) {
            continue;
          }
          setWorkspaceTabs((current) =>
            openTerminalTab(
              current,
              {
                slotId,
                title: displayTitle,
                threadId: run.threadId,
                cwd: '',
                launch: {
                  kind: 'worker',
                  workerId: worker.id,
                  roleId: worker.roleId,
                  roleName: worker.roleName,
                  ptyId: worker.terminalSlotId ?? null,
                  title: worker.title,
                },
                workerOutcome: {
                  liveness: worker.liveness,
                  failureCode: worker.failureCode,
                  report: worker.latestReport,
                },
                delegation: { workerId: worker.id, roleName: worker.roleName },
              },
              { activate: false, tabId },
            ),
          );
        }
      }
    };
    void openMissing();
    return () => {
      cancelled = true;
    };
  }, [orchestrationRunsByThread, activeThreadId]);
}
