import { TaskPage, createPersonalResourceInventory, createPersonalResourceResolver, type TaskPageProps } from '../../../../features/tasks/public.js';
import { dismissWorkspaceTabViews, releaseTaskBrowserAdmissions } from '../../../../features/workspace/public.js';
import { listPersonalResources, openPersonalResource, savePersonalResource } from '../../../../platform/tauri/personal-resources.js';
import { browserTaskList, browserTaskOpen } from '../../../../platform/tauri/browser-task.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useConsoleReviewLauncher } from '../runtime/useConsoleReviewLauncher.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import type { useTaskAskAbout } from '../runtime/useTaskAskAbout.js';
import type { useConsoleShellRuntime } from '../runtime/useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import { renderTaskResourceViewer } from './taskResourceViewer.js';

interface LiveTaskChatRendererInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  review: ReturnType<typeof useConsoleReviewLauncher>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
  onTaskPanelPresentation: NonNullable<TaskPageProps['onPresentationChange']>;
  askAbout?: ReturnType<typeof useTaskAskAbout>;
  onTalkToBot?: (conversationId: string) => void;
  onReturnToBot?: () => void;
}

/** Keeps active task chat rendering aligned with the dock clearance. */
export function useLiveTaskChatRenderer({ conversation, review, root, workspace, shell, workspaceCommands, onTaskPanelPresentation, askAbout, onTalkToBot, onReturnToBot }: LiveTaskChatRendererInput) {
  const onCompose = (conversationId: string) => (text: string) => {
    // Without `replace`, an unsent draft is kept and the text is only prefilled into an empty one.
    conversation.postComposerDraftRequest({ targetTabId: conversationId, text });
    conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
  };
  // A task chat has no tab to aim at: the task page owns the composer for its own conversation.
  const onSendMessage = (text: string) => { conversation.postComposerSubmitRequest(text); };
  // The task's own thread is native's owner scope for every resource call. It is read for exactly this chat:
  // the loaded snapshot when it is this chat's, else the task summary's scope. Never derived from the chat id.
  const taskThreadIdFor = (conversationId: string): string | null => {
    const snapshot = conversation.activeTaskSnapshot;
    if (snapshot && snapshot.binding.id === conversationId && snapshot.binding.threadId) return snapshot.binding.threadId;
    const task = conversation.activeTask;
    return task && task.conversationId === conversationId && task.scopeId ? task.scopeId : null;
  };
  return (conversationId: string, renderComposer?: TaskPageProps['renderComposer']): React.JSX.Element => {
    const task = conversation.activeTask?.conversationId === conversationId ? conversation.activeTask : null;
    const snapshot = conversation.activeTaskSnapshot?.binding.id === conversationId ? conversation.activeTaskSnapshot : undefined;
    const taskThreadId = () => taskThreadIdFor(conversationId);
    const threadId = taskThreadId();
    const resolver = createPersonalResourceResolver({ open: openPersonalResource, browserOpen: browserTaskOpen, releaseBrowser: releaseTaskBrowserAdmissions }, taskThreadId);
    return (
    <TaskPage
      accountId={root.currentUser?.id ?? null}
      identityRevision={task ? JSON.stringify([task.title, task.appearance]) : undefined}
      onIdentitySaved={() => { void root.taskRuntimeState.refreshTasks(); }}
      onTalk={onTalkToBot ? () => onTalkToBot(conversationId) : undefined}
      isVisible={root.routeState?.isLive ?? true}
      resolver={resolver}
      canvasScope={threadId ? { threadId, writable: !snapshot?.readOnly && task?.archivedAt == null } : undefined}
      inventory={createPersonalResourceInventory({ list: listPersonalResources, browserList: browserTaskList }, taskThreadId, conversationId)}
      closeGuard={(tab) => dismissWorkspaceTabViews([tab])}
      onPresentationChange={onTaskPanelPresentation}
      renderComposer={renderComposer}
      botSummary={task ?? undefined}
      // Same Projects policy as opening a Canvas: the viewer gets the whole workspace. The user can reopen either rail.
      onViewerOpened={() => workspace.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false })}
      onReturnToBot={onReturnToBot}
      renderViewer={(entry, context) => renderTaskResourceViewer({
        worktreePath: workspace.activeThread?.worktreePath ?? null,
        navigate: shell.navigate,
        openBrowserUrl: workspaceCommands.openBrowserUrl,
        onCompose: onCompose(conversationId),
        save: async (args) => {
          const threadId = taskThreadId();
          if (!threadId) throw new Error('This result cannot be saved right now.');
          return savePersonalResource({ threadId, ...args });
        },
      })(entry, context)}
      // The list is paginated metadata. An already opened conversation remains readable
      // when it is outside that page; unknown metadata uses the personal privacy filter.
      purpose={task ? task.purpose : 'personal'}
      taskKnown={task !== null || snapshot !== undefined}
      conversationId={conversationId}
      onCompose={onCompose(conversationId)}
      onSendMessage={onSendMessage}
      initialSnapshot={snapshot}
      resumeState={root.conversationResumeStates[conversationId]}
      worktreePath={workspace.activeThread?.worktreePath ?? null}
      bottomInset={conversation.composerClearance.height + conversation.composerClearance.gap}
      onViewChanges={workspace.showGitChanges}
      onReviewChanges={review.openWorktreeReview}
      onReconnect={async () => {
        await conversation.resumeManagedConversation(conversationId);
      }}
      onFork={askAbout ? ({ harnessId, displayName, text }) => {
        // Leaving the task can discard unsaved edits, so nothing changes until the shell's leave guard agrees.
        shell.withLeaveGuard(() => {
          // The prompt can stay open while another task is opened. A fork must never attach to that one.
          if (root.taskRuntimeState.activeTaskConversationRef.current !== conversationId) return;
          askAbout.startFork(harnessId, {
            id: `fork:${crypto.randomUUID()}`,
            label: 'Earlier task',
            detail: `Continue this task with ${displayName}`,
            text: '',
            pastedText: text,
          });
          root.taskRuntimeState.activeTaskConversationRef.current = null;
          root.taskRuntimeState.setActiveTaskConversationId(null);
          conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
        });
      } : undefined}
      onStartNewChat={() => {
        root.taskRuntimeState.activeTaskConversationRef.current = null;
        root.taskRuntimeState.setActiveTaskConversationId(null);
      }}
      onStateChange={(state) => {
        root.setHarnessConversationStates((current) => current[conversationId] === state
          ? current
          : { ...current, [conversationId]: state });
        if (['ready', 'idle', 'failed', 'closed'].includes(state)) void root.taskRuntimeState.refreshTasks();
      }}
    />
    );
  };
}
