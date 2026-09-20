import { WorkspaceTabStrip } from '../../../../features/workspace/public.js';
import { trackConversationGoal } from '../../../../features/goals/public.js';
import { useDelegatingConversationIds, WorkerTabBadge } from '../../../../features/orchestration/public.js';
import { activateTab, toggleTabPinned, type WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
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

/** A chat tab counts as working while its native session runs a turn. */
function workingChatTabIds(tabs: WorkspaceTab[], states: Readonly<Record<string, string>>): ReadonlySet<string> {
  const working = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind === 'chat' && tab.sessionId !== null) {
      const state = states[tab.sessionId];
      if (state === 'working' || state === 'creating') working.add(tab.id);
    }
  }
  return working;
}

/** Produces the shared primary/split tab-strip renderer. */
export function useWorkspaceTabStripRenderer({ conversation, document, terminal, workspace, workspaceCommands, root }: WorkspaceTabStripRendererInput) {
  // Only a chat that really has workers gets badge chrome, so an ordinary tab
  // keeps its ordinary width.
  const delegatingConversationIds = useDelegatingConversationIds();
  return (tabs: WorkspaceTab[], activeId: string, allowNewChat = true): React.JSX.Element => (
    <WorkspaceTabStrip
      tabs={tabs}
      activeId={activeId}
      workingTabIds={workingChatTabIds(tabs, root.harnessConversationStates)}
      onActivate={conversation.activateWorkspaceTab}
      onClose={document.closeWorkspaceTab}
      onNewTerminal={terminal.createTerminalTab}
      onNewMarkdown={() => void workspaceCommands.createMarkdownTab()}
      onNewPlan={workspaceCommands.createPlanTab}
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
      renderTabAccessory={(tab) => tab.kind === 'chat' && tab.sessionId !== null && delegatingConversationIds.has(tab.sessionId) ? (
        <WorkerTabBadge
          conversationId={tab.sessionId}
          onOpenWorker={(worker) => {
            // A managed worker is reached through its conversation; a terminal
            // or still-queued worker only has the tab admission created for it.
            if (worker.conversationId) {
              void conversation.openSavedConversation({ conversationId: worker.conversationId });
              return;
            }
            workspace.setWorkspaceTabs((current) => activateTab(current, `worker-tab-${worker.id}`));
          }}
        />
      ) : null}
    />
  );
}
