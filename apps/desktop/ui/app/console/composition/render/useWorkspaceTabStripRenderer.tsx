import {
  AgentToolCapacityIndicator,
  useAgentToolCapacity,
  WorkspaceTabStrip,
} from '../../../../features/workspace/public.js';
import { trackConversationGoal } from '../../../../features/goals/public.js';
import {
  useRunForParent,
  useThreadRun,
  useWorkerForConversation,
  useWorkerParentLinks,
  WorkerTabBadge,
  WorkerTabParentLink,
  type RunView,
  type WorkerView,
} from '../../../../features/orchestration/public.js';
import { revealTab, toggleTabPinned, type WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { openTerminalTab } from '../../../../entities/workspace-tab/model/terminal-tabs.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useTerminalTabCommands } from '../../../../features/terminal/public.js';

interface WorkspaceTabStripRendererInput {
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
  root: ReturnType<typeof useConsoleRootState>;
}

/** Chat and terminal tabs count as working while their native session or worker runs. */
function resolveWorkingTabIds(
  tabs: WorkspaceTab[],
  states: Readonly<Record<string, string>>,
  currentRun: RunView | null,
  runsByThread: ReadonlyMap<string, RunView>,
): ReadonlySet<string> {
  const working = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind === 'chat') {
      if (tab.sessionId !== null) {
        const state = states[tab.sessionId];
        if (state === 'working' || state === 'creating') {
          working.add(tab.id);
          continue;
        }
      }
      const workerId = tab.delegation?.workerId;
      if (workerId) {
        const run = currentRun ?? (tab.threadId ? runsByThread.get(tab.threadId) ?? null : null);
        const worker = run?.workers.find((w) => w.id === workerId);
        if (worker && (worker.liveness === 'working' || worker.liveness === 'starting' || worker.liveness === 'quiet')) {
          working.add(tab.id);
        }
      }
    } else if (tab.kind === 'terminal') {
      const liveness = tab.workerOutcome?.liveness;
      if (liveness === 'working' || liveness === 'starting' || liveness === 'quiet') {
        working.add(tab.id);
        continue;
      }
      const workerId = tab.delegation?.workerId ?? (tab.launch.kind === 'worker' ? tab.launch.workerId : null);
      const run = currentRun ?? (tab.threadId ? runsByThread.get(tab.threadId) ?? null : null);
      if (run && (workerId || tab.slotId)) {
        const worker = run.workers.find(
          (w) => (workerId && w.id === workerId) || (w.terminalSlotId && w.terminalSlotId === tab.slotId),
        );
        if (worker && (worker.liveness === 'working' || worker.liveness === 'starting' || worker.liveness === 'quiet')) {
          working.add(tab.id);
        }
      }
    }
  }
  return working;
}

/** Produces the shared primary/split tab-strip renderer. */
export function useWorkspaceTabStripRenderer({ conversation, document, terminal, workspace, workspaceCommands, root }: WorkspaceTabStripRendererInput) {
  const capacity = useAgentToolCapacity();
  const workerParentLinks = useWorkerParentLinks();
  const activeRun = useThreadRun(workspace.activeThread?.id ?? null);
  const activeConversationId = workspace.activeWorkspaceTab?.kind === 'chat'
    ? workspace.activeWorkspaceTab.sessionId
    : null;
  const parentRun = useRunForParent(activeConversationId);
  const asWorker = useWorkerForConversation(activeConversationId);
  const currentRun = activeRun ?? parentRun ?? asWorker?.run ?? null;

  const openWorker = (worker: WorkerView): void => {
    if (worker.conversationId) {
      void conversation.openSavedConversation({ conversationId: worker.conversationId });
      return;
    }
    const tabId = `worker-tab-${worker.id}`;
    workspace.setWorkspaceTabs((current) => {
      if (current.tabs.some((t) => t.id === tabId)) {
        return revealTab(current, tabId);
      }
      return openTerminalTab(
        current,
        {
          slotId: worker.terminalSlotId ?? `queued-${worker.id}`,
          title: worker.liveness === 'queued' ? `${worker.title} (Queued)` : worker.title,
          threadId: workspace.activeThread?.id ?? '',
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
        { activate: true, tabId },
      );
    });
  };

  // `onActivate` lets the split pane switch its own tab without moving the main pane.
  return (
    tabs: WorkspaceTab[],
    activeId: string,
    allowNewChat = true,
    onActivate: (id: string) => void = conversation.activateWorkspaceTab,
  ): React.JSX.Element => (
    <WorkspaceTabStrip
      tabs={tabs}
      activeId={activeId}
      workingTabIds={resolveWorkingTabIds(tabs, root.harnessConversationStates, currentRun, root.orchestrationRunsByThread)}
      onActivate={onActivate}
      onClose={document.closeWorkspaceTab}
      onNewTerminal={terminal.createTerminalTab}
      onNewMarkdown={() => void workspaceCommands.createMarkdownTab()}
      onNewBrowser={workspaceCommands.createBrowserTab}
      onNewHarnessChat={workspaceCommands.startNewHarnessChat}
      onNewTerminalAgent={terminal.createTerminalAgentTab}
      onManageAgents={workspaceCommands.openAgentSettings}
      canUseTerminals={workspace.activeThread !== null}
      onRename={document.renameWorkspaceTab}
      onTogglePin={(id) => workspace.setWorkspaceTabs((current) => toggleTabPinned(current, id))}
      onSplit={workspaceCommands.moveWorkspaceTabToSplit}
      onTrackConversation={async (conversationId) => { await trackConversationGoal(conversationId); }}
      agentOwnedTabId={document.documentAgent.state.run?.tabId ?? null}
      allowNewChat={allowNewChat}
      renderTrailingAccessory={() =>
        <div className="flex min-w-0 items-stretch gap-1">
          <AgentToolCapacityIndicator browser={capacity.browser} computer={capacity.computer} />
          {currentRun ? (
            <WorkerTabBadge
              run={currentRun}
              onOpenWorker={openWorker}
            />
          ) : null}
        </div>
      }
      renderTabAccessory={(tab, active) => {
        let workerId: string | null = null;
        if (tab.kind === 'chat') {
          workerId = tab.delegation?.workerId ?? tab.sessionId ?? null;
        } else if (tab.kind === 'terminal') {
          workerId = tab.delegation?.workerId
            ?? (tab.launch.kind === 'worker' ? tab.launch.workerId : null)
            ?? (tab.id.startsWith('worker-tab-') ? tab.id.slice('worker-tab-'.length) : null)
            ?? null;
        }
        const parentLink = (workerId ? workerParentLinks.get(workerId) : null)
          ?? (tab.kind === 'chat' && tab.sessionId ? workerParentLinks.get(tab.sessionId) : null)
          ?? workerParentLinks.get(tab.id)
          ?? workerParentLinks.get(tab.title)
          ?? null;
        if (!parentLink) return null;
        return (
          <WorkerTabParentLink
            parentTitle={parentLink.parent.title}
            active={active}
            onOpenParent={() => {
              if (parentLink.parentConversationId) {
                void conversation.openSavedConversation({ conversationId: parentLink.parentConversationId });
                return;
              }
              workspace.setWorkspaceTabs((current) => revealTab(current, `worker-tab-${parentLink.parent.id}`));
            }}
          />
        );
      }}
    />
  );
}
