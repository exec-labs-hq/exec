import type { JSX } from 'react';

import type {
  AgentSessionReason,
  AgentSessionSummary,
} from '../../../../entities/agent-session/model/contracts.js';
import {
  AgentSessionCoverageList,
  AgentSessionsToolbar,
  useAgentSessionPaneController,
} from '../../../agent-sessions/right-panel/public.js';
import { AgentSessionsList, renderAgentMark } from './AgentSessionsList.js';
import { AgentSessionsMenu } from './AgentSessionsMenu.js';
import { ContinueAgentSession } from './ContinueAgentSession.js';

export interface AgentSessionsPaneProps {
  repositoryId: string | null;
  threadId: string | null;
  /** The conversation shown in the centre workspace, if any. */
  activeConversationId: string | null;
  /** Reopens one session, returning its failure reason when it cannot be reopened. */
  onResume: (
    session: AgentSessionSummary,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  /** Starts a new session from a previous one, in the chosen destination. */
  onContinue: (
    session: AgentSessionSummary,
    destinationAgentId: string,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  onNewSession: () => void;
  onManageAgents: () => void;
}

/** Workspace right-rail composition for the Agent Sessions history. */
export function AgentSessionsPane({
  repositoryId,
  threadId,
  activeConversationId,
  onResume,
  onContinue,
  onNewSession,
  onManageAgents,
}: AgentSessionsPaneProps): JSX.Element {
  const controller = useAgentSessionPaneController({ repositoryId, threadId, onResume, onContinue });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AgentSessionsToolbar
        repositoryId={controller.effectiveRepositoryId}
        threadId={threadId}
        initialLoading={controller.view.initialLoading}
        refreshing={controller.view.refreshing}
        updatedAt={controller.view.updatedAt}
        scope={controller.scope}
        stale={controller.view.stale}
        partial={controller.view.partial}
        onRefresh={controller.view.refresh}
        onNewSession={onNewSession}
        onScopeChange={controller.setScope}
      />
      <AgentSessionsList
        activeConversationId={activeConversationId}
        controller={controller}
        onManageAgents={onManageAgents}
      />
      {controller.view.coverage.length > 0 && (
        <AgentSessionCoverageList
          coverage={controller.view.coverage}
          expanded={controller.coverageExpanded}
          onToggleExpanded={controller.toggleCoverageExpanded}
          showAll={controller.showAllCoverage}
          onToggleShowAll={controller.toggleShowAllCoverage}
          renderAgentMark={renderAgentMark}
        />
      )}
      <AgentSessionsMenu controller={controller} />
      {controller.continuing && (
        <ContinueAgentSession
          session={controller.continuing}
          onCancel={controller.cancelContinuation}
          onConfirm={controller.confirmContinuation}
        />
      )}
    </div>
  );
}
