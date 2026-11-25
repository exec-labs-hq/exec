import { WorkspaceRightPanelHost as RightPanel } from '../../../features/workspace/public.js';
import { createTerminalSessionId } from '../../../features/terminal/public.js';
import { reconcileRenamedWorkspaceEntry, removeWorkspaceEntryTabs } from '../../../entities/workspace-tab/model/file-reconciliation.js';
import { openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { unsavedWorkspaceEntryTabCount } from '../../../entities/workspace-tab/model/unsaved-changes.js';
import { FilesPanelToggle } from '../shell/TabStripToggles.js';
import { ExecErrorBoundary } from '../shell/ExecErrorBoundary.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

/** Keeps the live right rail mounted while its grid column animates. */
export function ConsoleRightPanelRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element | null {
  const { conversation, document, review, root, workspace, workspaceCommands } = ports;
  const activeThread = workspace.activeThread;
  if (!root.routeState.isLive || !activeThread) return null;
  return (
    <ExecErrorBoundary scope="right" resetKeys={[activeThread.id]}>
      <RightPanel
        rootPath={activeThread.worktreePath}
        repository={workspace.activeRepository}
        thread={activeThread}
        changesVersion={root.changesVersion}
        filesVersion={root.filesVersion}
        gitChangesRequest={workspace.gitChangesRequest}
        unsavedChanges={document.unsavedWorkspaceChanges}
        activeFilePath={conversation.activeFilePath}
        onOpenTerminal={(cwd) => workspace.setWorkspaceTabs((current) => openTerminalTab(current, {
          slotId: createTerminalSessionId(),
          title: 'Terminal',
          threadId: activeThread.id,
          cwd,
        }))}
        onOpenFile={workspaceCommands.openWorkspaceFile}
        onWorkspaceEntryRenamed={(fromPath, entry) => workspace.setWorkspaceTabs((current) => (
          reconcileRenamedWorkspaceEntry(current, fromPath, entry)
        ))}
        onWorkspaceEntryTrashed={(path) => workspace.setWorkspaceTabs((current) => removeWorkspaceEntryTabs(current, path))}
        onWorkspaceFilesChanged={() => {
          root.setFilesVersion((version) => version + 1);
          root.setChangesVersion((version) => version + 1);
        }}
        getWorkspaceEntryStatus={(path) => {
          const agentTab = workspace.workspaceTabs.tabs.find((tab) => tab.id === document.documentAgent.state.run?.tabId);
          const agentPath = agentTab?.kind === 'markdown' ? agentTab.path : null;
          return {
            dirtyCount: unsavedWorkspaceEntryTabCount(workspace.workspaceTabs, path),
            agentIsEditing: agentPath !== null && (agentPath === path || agentPath.startsWith(`${path}/`)),
          };
        }}
        onOpenChange={(change) => workspaceCommands.openWorkspaceDiff(change, 'head')}
        onRequestReview={review.openWorktreeReview}
        onOpenWorkspacePath={async (relativePath) => {
          const entry = await workspaceCommands.resolveWorkspaceFileLink(relativePath);
          if (entry === null) return false;
          workspaceCommands.openWorkspaceFile(entry);
          return true;
        }}
        onOpenUnsavedChange={workspaceCommands.openUnsavedWorkspaceChange}
        headerAction={workspace.showRight
          ? <FilesPanelToggle open onToggle={() => workspace.showSidePanel('right', false)} />
          : undefined}
        width={workspace.rightRailWidth}
        onResizeWidth={workspace.setRightRailWidth}
        activeConversationId={conversation.composerOwnerTab?.kind === 'chat'
          ? conversation.composerOwnerTab.sessionId
          : null}
        onNewConversation={conversation.createChat}
        onResumeAgentSession={workspaceCommands.resumeAgentSession}
        onContinueAgentSession={workspaceCommands.continueAgentSession}
        onManageAgents={workspaceCommands.openAgentSettings}
      />
    </ExecErrorBoundary>
  );
}
