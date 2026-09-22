import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import type { RunView } from '../model/contracts.js';
import { orchestrationRunTree } from '../model/tree.js';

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
        if (worker.id === rootWorkerId) continue;
        if (dismissedWorkerIdsRef.current.has(worker.id)) continue;
        admittedWorkerIdsRef.current.add(worker.id);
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
            existing.workerOutcome?.report === worker.latestReport &&
            (existing.workerOutcome?.reportSource ?? null) === (worker.latestReportSource ?? null) &&
            (existing.workerOutcome?.reportRevision ?? null) === (worker.latestReportRevision ?? null)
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
                  reportSource: worker.latestReportSource ?? null,
                  reportRevision: worker.latestReportRevision ?? null,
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
