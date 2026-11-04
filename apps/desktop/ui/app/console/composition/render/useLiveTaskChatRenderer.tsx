import { LiveTaskChat } from '../../../../features/tasks/public.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useConsoleReviewLauncher } from '../runtime/useConsoleReviewLauncher.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';

interface LiveTaskChatRendererInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  review: ReturnType<typeof useConsoleReviewLauncher>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Keeps active task chat rendering aligned with the dock clearance. */
export function useLiveTaskChatRenderer({ conversation, review, root, workspace }: LiveTaskChatRendererInput) {
  return (conversationId: string): React.JSX.Element => (
    <LiveTaskChat
      purpose={conversation.activeTask?.purpose}
      taskKnown={conversation.activeTask !== null}
      conversationId={conversationId}
      onCompose={(text) => {
        // Without `replace`, an unsent draft is kept and the text is only prefilled into an empty one.
        conversation.postComposerDraftRequest({ targetTabId: conversationId, text });
        conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
      }}
      initialSnapshot={conversation.activeTaskSnapshot}
      resumeState={root.conversationResumeStates[conversationId]}
      worktreePath={workspace.activeThread?.worktreePath ?? null}
      bottomInset={conversation.composerClearance.height + conversation.composerClearance.gap}
      onViewChanges={workspace.showGitChanges}
      onReviewChanges={review.openWorktreeReview}
      onReconnect={async () => {
        await conversation.resumeManagedConversation(conversationId);
      }}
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
}
