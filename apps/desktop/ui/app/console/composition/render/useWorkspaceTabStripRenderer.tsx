import { useEffect, useRef } from 'react';
import {
  isGenericDetachable,
  WorkspaceTabStrip,
} from '../../../../features/workspace/public.js';
import {
  useRunForParent,
  useThreadRun,
  useWorkerForConversation,
  useWorkerParentLinks,
  WorkerTabBadge,
  WorkerTabParentLink,
  type RunView,
} from '../../../../features/orchestration/public.js';
import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import { toggleTabPinned, type WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { MotionImportDialogs, useMotionImport, usePendingCanvasTitles } from '../../../../features/studio/public.js';
import { showErrorToast } from '../../../../components/toast.js';
import { browserDetach } from '../../../../platform/tauri/browser.js';
import { delegatedWorkerOpener } from '../runtime/delegatedWorkerOpener.js';
import { FilesPanelToggle } from '../../shell/TabStripToggles.js';
import { useTitleBarInteractions } from '../../shell/useTitleBarInteractions.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useTerminalTabCommands } from '../../../../features/terminal/public.js';

interface WorkspaceTabStripRendererInput {
  runExplicitThreadAction: (threadId: string, action: () => void) => Promise<void>;
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
  root: ReturnType<typeof useConsoleRootState>;
}

/** Window edges a workspace tab strip touches. */
export type TabStripEdge = 'left' | 'right' | 'both';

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
export function useWorkspaceTabStripRenderer({ conversation, document, terminal, workspace, workspaceCommands, root, runExplicitThreadAction }: WorkspaceTabStripRendererInput) {
  const pendingTitles = usePendingCanvasTitles();
  const { handleTitleBarDoubleClick, handleTitleBarMouseDown } = useTitleBarInteractions();
  const workerParentLinks = useWorkerParentLinks();
  const activeRun = useThreadRun(workspace.activeThread?.id ?? null);
  const activeThreadId = workspace.activeThread?.id ?? null;
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const motionImport = useMotionImport({
    getThreadId: () => activeThreadIdRef.current,
    captureGuard: () => {
      const startedThreadId = activeThreadIdRef.current;
      return () => Boolean(startedThreadId && activeThreadIdRef.current === startedThreadId);
    },
    openProject: (slug, projectId, isCurrent) => workspaceCommands.openCanvasTab(slug, projectId, isCurrent, false, 'editor'),
  });
  const cancelMotionImport = motionImport.cancel;
  const dismissMotionGuide = motionImport.dismissGuide;
  useEffect(() => { cancelMotionImport(); dismissMotionGuide(); }, [activeThreadId, cancelMotionImport, dismissMotionGuide]);
  const activeConversationId = workspace.activeWorkspaceTab?.kind === 'chat'
    ? workspace.activeWorkspaceTab.sessionId
    : null;
  const parentRun = useRunForParent(activeConversationId);
  const asWorker = useWorkerForConversation(activeConversationId);
  // Who owns the active tab decides first. The thread's current run is only the answer for a tab
  // that belongs to no run, because the newest run in a worktree is not always this tab's.
  const currentRun = parentRun ?? asWorker?.run ?? activeRun ?? null;

  const openWorker = delegatedWorkerOpener({
    activeThreadId: workspace.activeThread?.id ?? null,
    openSavedConversation: conversation.openSavedConversation,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
  });

  // `onActivate` lets the split pane switch its own tab without moving the main pane.
  // `edge` says which window edges the strip touches: the leading strip clears the
  // traffic lights over a collapsed sidebar, the trailing one carries the rail toggles.
  return (
    tabs: WorkspaceTab[],
    activeId: string,
    allowNewChat = true,
    onActivate: (id: string) => void = conversation.activateWorkspaceTab,
    edge: TabStripEdge = 'both',
  ): React.JSX.Element => (
    <>
      <WorkspaceTabStrip
      tabs={pendingTitles.size ? tabs.map((tab) => {
        const pending = tab.kind === 'canvas' ? pendingTitles.get(tab.id) : undefined;
        return pending ? { ...tab, title: pending.title } : tab;
      }) : tabs}
      activeId={activeId}
      workingTabIds={resolveWorkingTabIds(tabs, root.harnessConversationStates, currentRun, root.orchestrationRunsByThread)}
      onActivate={id => {
        const tab = tabs.find(item => item.id === id);
        const threadId = tab && 'threadId' in tab ? tab.threadId : workspace.activeThreadId;
        if (!threadId) { onActivate(id); return; }
        void runExplicitThreadAction(threadId, () => onActivate(id));
      }}
      onClose={document.closeWorkspaceTab}
      onNewTerminal={terminal.createTerminalTab}
      onNewMarkdown={() => void workspaceCommands.createMarkdownTab()}
      onNewBrowser={workspaceCommands.createBrowserTab}
      onNewCanvas={() => void workspaceCommands.createCanvasTab()}
      onNewEditor={() => void workspaceCommands.createEditorTab()}
      onImportMotion={allowNewChat && activeThreadId ? () => void motionImport.start() : undefined}
      onNewArtifact={() => void workspaceCommands.createArtifactTab()}
      onNewHarnessChat={workspaceCommands.startNewHarnessChat}
      onNewTerminalAgent={terminal.createTerminalAgentTab}
      onManageAgents={workspaceCommands.openAgentSettings}
      canUseTerminals={workspace.activeThread !== null}
      onRename={document.renameWorkspaceTab}
      onTogglePin={(id) => workspace.setWorkspaceTabs((current) => toggleTabPinned(current, id))}
      onSplit={workspaceCommands.moveWorkspaceTabToSplit}
      getDetach={(tab) => {
        // The video editor has no window of its own; its player pops out from the timeline instead.
        if (tab.kind === 'canvas') return tab.detached || isEditorSurface(tab) ? undefined : () => document.popOutWorkspaceTab(tab.id);
        // A document an agent is writing stays here, so its output lands in the one visible copy.
        if (isGenericDetachable(tab) && tab.id !== document.documentAgent.state.run?.tabId) return () => { void document.detachWorkspaceTab(tab.id); };
        if (tab.kind === 'browser' && !tab.detached) {
          return () => {
            void browserDetach(tab.webviewLabel, tab.url).catch(() => {
              showErrorToast("Couldn't move tab to a separate window. Try again.", 'browser:detach');
            });
          };
        }
        return undefined;
      }}
      agentOwnedTabId={document.documentAgent.state.run?.tabId ?? null}
      allowNewChat={allowNewChat}
      onBackgroundMouseDown={handleTitleBarMouseDown}
      onBackgroundDoubleClick={handleTitleBarDoubleClick}
      leading={edge === 'left' || edge === 'both'}
      // While the panel is open its own header carries the toggle.
      renderEndControl={(edge === 'right' || edge === 'both') && !workspace.showRight && workspace.canShowRight !== false ? () => (
        <FilesPanelToggle open={false} onToggle={() => workspace.showSidePanel('right', true)} />
      ) : undefined}
      renderTrailingAccessory={() =>
        currentRun ? (
          <div className="flex min-w-0 items-stretch gap-1">
            <WorkerTabBadge
              run={currentRun}
              onOpenWorker={openWorker}
            />
          </div>
        ) : null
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
              openWorker(parentLink.parent);
            }}
          />
        );
      }}
      />
      {allowNewChat && <MotionImportDialogs
        flow={motionImport}
        onUseGuideAsReference={(_guide, brief) => {
          conversation.postComposerDraftRequest({ targetTabId: conversation.draftContextId, text: brief, replace: true });
          conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
        }}
      />}
    </>
  );
}
