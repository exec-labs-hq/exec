import { WorkspaceTabContentAdapter } from '../../../../features/workspace/public.js';
import type { RemotePlan } from '../../../../features/goals/public.js';
import { writeWorkspaceFile } from '../../../../platform/tauri/files/content.js';
import { updateDiffTab } from '../../../../entities/workspace-tab/model/diff-tabs.js';
import { updateEditTab } from '../../../../entities/workspace-tab/model/file-tabs.js';
import { updateMarkdownTab } from '../../../../entities/workspace-tab/model/markdown-tabs.js';
import { openOutputTab } from '../../../../entities/workspace-tab/model/output-tabs.js';
import { setGoalTabView } from '../../../../entities/workspace-tab/model/goal-tabs.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { useConsoleComposerRuntime } from '../runtime/useConsoleComposerRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsolePlanFlows } from '../runtime/useConsolePlanFlows.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useConsoleReviewLauncher } from '../runtime/useConsoleReviewLauncher.js';
import type { useConsoleShellRuntime } from '../runtime/useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';

interface WorkspaceTabContentRendererInput {
  composer: ReturnType<typeof useConsoleComposerRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  onBindPlanRepository: (plan: RemotePlan) => Promise<void>;
  plans: ReturnType<typeof useConsolePlanFlows>;
  root: ReturnType<typeof useConsoleRootState>;
  review: ReturnType<typeof useConsoleReviewLauncher>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
}

/** Renders the active workspace tab through the final tab-content adapter. */
export function useWorkspaceTabContentRenderer({
  composer,
  conversation,
  document,
  onBindPlanRepository,
  plans,
  root,
  review,
  shell,
  workspace,
  workspaceCommands,
}: WorkspaceTabContentRendererInput) {
  return (tab: WorkspaceTab): React.JSX.Element => {
    const composerOwnsTab = conversation.composerOwnerTab?.id === tab.id;
    return (
      <WorkspaceTabContentAdapter
        tab={tab}
        worktreePath={workspace.activeThread?.worktreePath ?? null}
        bottomInset={composerOwnsTab ? conversation.composerClearance.height + conversation.composerClearance.gap : 0}
        currentTask={conversation.planWorkContext?.currentTask ?? null}
        snapshots={root.restoredConversationSnapshots}
        resumeState={tab.kind === 'chat' && tab.sessionId ? root.conversationResumeStates[tab.sessionId] : undefined}
        onReconnect={async (conversationId) => { await conversation.resumeManagedConversation(conversationId); }}
        onStartNewChat={workspaceCommands.startNewHarnessChat}
        onOpenOutput={(conversationId, output) => workspace.setWorkspaceTabs((current) => openOutputTab(current, {
          ...output,
          conversationId,
        }))}
        workspaceFileLinks={{
          openWorkspaceFile: workspaceCommands.openWorkspaceFile,
          resolveWorkspaceFileLink: workspaceCommands.resolveWorkspaceFileLink,
        }}
        onConversationStateChange={(conversationId, state) => {
          root.setHarnessConversationStates((current) => current[conversationId] === state
            ? current
            : { ...current, [conversationId]: state });
          if (['ready', 'idle', 'failed', 'closed'].includes(state)) void root.taskRuntimeState.refreshTasks();
        }}
        onSnapshotLoaded={(conversationId, snapshot) => {
          root.setRestoredConversationSnapshots((current) => ({ ...current, [conversationId]: snapshot }));
        }}
        onViewChanges={workspace.showGitChanges}
        onReviewChanges={review.openWorktreeReview}
        agentOwnedDocumentId={document.documentAgent.state.run?.tabId ?? null}
        onMarkdownChange={(markdown, content) => workspace.setWorkspaceTabs((current) => (
          updateMarkdownTab(current, markdown.id, { content })
        ))}
        onMarkdownSave={document.saveMarkdownDocument}
        onEditDiagnosticsChange={(edit, hasErrors) => workspace.setWorkspaceTabs((current) => (
          updateEditTab(current, edit.path, { hasErrors })
        ))}
        onEditChange={(edit, content) => workspace.setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
          content,
          dirty: content !== edit.savedContent,
        }))}
        onEditSave={async (edit) => {
          if (edit.content === null) return;
          const metadata = await writeWorkspaceFile(edit.path, edit.content, edit.metadata?.modifiedAt);
          workspace.setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
            dirty: false,
            savedContent: edit.content,
            metadata,
          }));
          root.setChangesVersion((version) => version + 1);
        }}
        onDiffModeChange={(diff, mode) => workspace.setWorkspaceTabs((current) => (
          updateDiffTab(current, diff.path, { mode })
        ))}
        onDiffChange={(diff, content) => workspace.setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
          content,
          dirty: content !== diff.savedContent,
        }))}
        onDiffSave={async (diff) => {
          if (diff.content === null || diff.mode !== 'edit') return;
          await writeWorkspaceFile(diff.path, diff.content);
          workspace.setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
            dirty: false,
            savedContent: diff.content,
          }));
          root.setChangesVersion((version) => version + 1);
        }}
        onFixReviewFinding={workspaceCommands.fixReviewFindingWithAI}
        onCloseTerminal={document.closeWorkspaceTab}
        planInspectorHost={workspace.planInspectorHost}
        onNavigate={shell.navigate}
        onBindPlanRepository={onBindPlanRepository}
        onStartPlanImplementation={plans.startPlanImplementation}
        onRequestPlanReview={review.openPlanReview}
        onRequestPlanCommentReview={review.openPlanCommentReview}
        onGoalViewChange={(tabId, view) => {
          workspace.setWorkspaceTabs((current) => setGoalTabView(current, tabId, view));
          if (view === 'changes') workspace.showGitChanges();
        }}
        terminalAgents={conversation.promptTerminalAgents}
        onSubmitToTerminalAgent={workspaceCommands.submitTerminalAgentPrompt}
      />
    );
  };
}
