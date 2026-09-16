import { AgentSessionsPane } from './agent-sessions/public.js';
import type { RightPanelProps } from './model.js';

type WorkspaceRightPanelSessionsProps = Pick<RightPanelProps,
  'activeConversationId' | 'onContinueAgentSession' | 'onManageAgents' | 'onNewConversation' | 'onResumeAgentSession' | 'repository' | 'thread'
>;

/** Session destination composition, retaining the existing Sessions feature surface. */
export function WorkspaceRightPanelSessions({
  activeConversationId, onContinueAgentSession, onManageAgents, onNewConversation, onResumeAgentSession, repository, thread,
}: WorkspaceRightPanelSessionsProps): React.JSX.Element {
  return <AgentSessionsPane repositoryId={repository?.id ?? null} threadId={thread?.id ?? null}
    activeConversationId={activeConversationId ?? null} onResume={onResumeAgentSession}
    onContinue={onContinueAgentSession} onNewSession={onNewConversation} onManageAgents={onManageAgents} />;
}
