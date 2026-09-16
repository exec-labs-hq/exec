import { WorkspaceTabStrip } from '../../../../features/workspace/public.js';
import { toggleTabPinned, type WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import type { useTerminalTabCommands } from '../../../../features/terminal/public.js';

interface WorkspaceTabStripRendererInput {
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
}

/** Produces the shared primary/split tab-strip renderer. */
export function useWorkspaceTabStripRenderer({ conversation, document, terminal, workspace, workspaceCommands }: WorkspaceTabStripRendererInput) {
  return (tabs: WorkspaceTab[], activeId: string, allowNewChat = true): React.JSX.Element => (
    <WorkspaceTabStrip
      tabs={tabs}
      activeId={activeId}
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
      agentOwnedTabId={document.documentAgent.state.run?.tabId ?? null}
      allowNewChat={allowNewChat}
    />
  );
}
