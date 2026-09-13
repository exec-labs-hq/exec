/**
 * Every user-facing string this surface can show, in one place.
 *
 * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
 *
 * Two rules hold this module together. First, components never turn an
 * exception into copy: native code returns a closed set of reason codes and
 * this is the only place that maps them, so a code nobody wrote copy for is a
 * compile error rather than a raw string in the rail. Second, nothing here may
 * name a mechanism - no process, transport, parser, path, or database - because
 * none of those are things a person asked about.
 */
import type { AgentSessionReason } from '../../shared/ipc.js';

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

/**
 * Why a row cannot be reopened, in one short phrase.
 *
 * The exhaustive `switch` is the point: adding a reason code in Rust without
 * adding copy here fails type checking.
 */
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
      // Exhaustiveness guard. Unreachable while the union above is complete.
      const unexpected: never = reason;
      return unexpected;
    }
  }
}

/**
 * The compact explanation that sits on a one-line session row.
 *
 * A bare "Unavailable" made a recoverable state look broken. Keep this short
 * enough for the rail, but name the fact that determines what happens next.
 */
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
 * Native returns `agent_session.<reason>` as the error `code`. Anything else -
 * a thrown string, a transport failure, a bug - is reported as `internal`,
 * because copy for "we do not know" is still better copy than an exception
 * message rendered into the rail.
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

/**
 * A compact relative time, matching the Conversations list this replaced.
 *
 * Absolute times are deliberately avoided until a day has passed: "8m" is what
 * a person scanning a list needs, and a formatted clock time in a narrow rail
 * is noise.
 */
export function updatedLabel(updatedAtSeconds: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - updatedAtSeconds * 1000);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return `${Math.floor(days / 365) >= 1 ? `${Math.floor(days / 365)}y` : `${Math.floor(days / 30)}mo`}`;
}

/**
 * The date-group heading a row belongs under.
 *
 * Sentence case, and phrased the way a person would say it out loud. "This
 * week" was ambiguous next to Today and Yesterday - it read as if it included
 * them - so the label says "Earlier this week" and means it. "Before that"
 * beats "Earlier" for the same reason: it is relative to the group above it
 * rather than to nothing.
 *
 * Boundaries are calendar days in local time, not fixed multiples of 24 hours,
 * so a session from 11pm last night is Yesterday at 1am rather than Today.
 */
export function dateGroupLabel(updatedAtSeconds: number, now = Date.now()): string {
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const day = 86_400_000;
  const timestamp = updatedAtSeconds * 1000;
  if (timestamp >= startOfToday) return AGENT_SESSIONS_COPY.today;
  if (timestamp >= startOfToday - day) return AGENT_SESSIONS_COPY.yesterday;
  if (timestamp >= startOfToday - 6 * day) return AGENT_SESSIONS_COPY.thisWeek;
  if (timestamp >= startOfToday - 13 * day) return AGENT_SESSIONS_COPY.lastWeek;
  if (timestamp >= startOfToday - 29 * day) return AGENT_SESSIONS_COPY.thisMonth;
  return AGENT_SESSIONS_COPY.earlier;
}
