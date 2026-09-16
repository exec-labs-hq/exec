/**
 * Every user-facing string this surface can show, in one place.
 *
 * Components never turn an exception into copy: native code returns a closed
 * set of reason codes and this is the only place that maps them.
 */
import type { AgentSessionReason } from '../../../entities/agent-session/model/contracts.js';

export const AGENT_SESSIONS_COPY = {
  destination: 'Agent sessions',
  initialLoad: 'Looking for agent sessions',
  updating: 'Updating',
  empty: 'No agent sessions for this Project.',
  emptyDetail: 'Sessions from your coding agents will appear here.',
  emptyAll: 'No agent sessions found on this device.',
  emptyAllDetail: 'Sessions from your coding agents across all projects will appear here.',
  noRepository: 'Open a Project to see agent sessions.',
  partialFailure: "Some agent sessions couldn't be loaded.",
  fullFailure: "Couldn't load agent sessions.",
  fullFailureDetail: 'Your sessions were not changed.',
  refreshFailure: "Couldn't update agent sessions.",
  sourceMissing: 'This session is no longer available.',
  resume: 'Resume',
  resumeUnavailable: 'Resume unavailable',
  today: 'Today',
  yesterday: 'Yesterday',
  thisWeek: 'Earlier this week',
  lastWeek: 'Last week',
  thisMonth: 'Earlier this month',
  earlier: 'Before that',
  continue: 'Continue in new session',
  tryAgain: 'Try again',
  refresh: 'Refresh',
  manageAgents: 'Manage agents',
  newSession: 'New session',
  managed: 'Managed agent',
  terminal: 'Terminal agent',
} as const;

/** Why a row cannot be reopened, in one short phrase. */
export function resumeUnavailableCopy(reason: AgentSessionReason | null): string {
  switch (reason) {
    case 'working_copy_unavailable':
      return 'The project folder this session used was deleted or moved.';
    case 'resume_unsupported':
      return 'This agent cannot reopen a previous session.';
    case 'destination_unavailable':
      return 'This agent is not available on this computer.';
    case 'source_changed':
    case 'source_unavailable':
      return AGENT_SESSIONS_COPY.sourceMissing;
    case 'source_permission_denied':
      return 'Exec does not have permission to read this session.';
    case 'source_format_changed':
      return 'This session was saved in a format Exec does not recognise.';
    case 'repository_unavailable':
      return 'This project is not open in Exec.';
    case 'source_limited':
    case 'catalog_changed':
    case 'timed_out':
    case 'internal':
    case null:
      return 'This session cannot be reopened.';
    default: {
      const unexpected: never = reason;
      return unexpected;
    }
  }
}

/** The compact explanation that sits on a one-line session row. */
export function resumeStatusCopy(reason: AgentSessionReason | null): string {
  switch (reason) {
    case 'working_copy_unavailable':
      return 'Deleted';
    case 'destination_unavailable':
      return 'Agent not ready';
    case 'source_changed':
    case 'source_unavailable':
      return 'Session missing';
    case 'source_permission_denied':
      return 'Access needed';
    case 'source_format_changed':
      return 'Unsupported format';
    case 'resume_unsupported':
      return AGENT_SESSIONS_COPY.resumeUnavailable;
    case 'repository_unavailable':
      return 'Not in Exec';
    case 'source_limited':
    case 'catalog_changed':
    case 'timed_out':
    case 'internal':
    case null:
      return "Can't resume";
    default: {
      const unexpected: never = reason;
      return unexpected;
    }
  }
}

/** What an action failure says, scoped to the row that failed. */
export function actionFailureCopy(reason: AgentSessionReason | null): string {
  switch (reason) {
    case 'source_changed':
    case 'source_unavailable':
    case 'catalog_changed':
      return AGENT_SESSIONS_COPY.sourceMissing;
    case 'working_copy_unavailable':
      return 'The working copy this session used is no longer open.';
    case 'source_permission_denied':
      return 'Exec does not have permission to read this session.';
    case 'source_format_changed':
      return 'This session was saved in a format Exec does not recognise.';
    case 'destination_unavailable':
      return 'That agent is not available on this computer.';
    case 'resume_unsupported':
      return 'This session cannot be reopened.';
    case 'timed_out':
      return 'That took too long. Try again.';
    case 'source_limited':
    case 'repository_unavailable':
    case 'internal':
    case null:
      return "That didn't work. Try again.";
    default: {
      const unexpected: never = reason;
      return unexpected;
    }
  }
}

/** The one-line notice above the list, when the catalog is only partly usable. */
export function partialNoticeCopy(reason: AgentSessionReason | null): string {
  return reason === 'source_limited'
    ? 'Showing the most recent sessions.'
    : AGENT_SESSIONS_COPY.partialFailure;
}

/**
 * Pull the reason code out of a native error.
 *
 * Native returns `agent_session.<reason>` as the error `code`. Anything else
 * becomes `internal`, so the rail never renders an exception message.
 */
export function reasonOf(error: unknown): AgentSessionReason | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !code.startsWith('agent_session.')) return 'internal';
  const reason = code.slice('agent_session.'.length);
  const known: AgentSessionReason[] = [
    'source_unavailable',
    'source_permission_denied',
    'source_changed',
    'source_format_changed',
    'source_limited',
    'repository_unavailable',
    'working_copy_unavailable',
    'resume_unsupported',
    'destination_unavailable',
    'catalog_changed',
    'timed_out',
    'internal',
  ];
  return known.find((candidate) => candidate === reason) ?? 'internal';
}
