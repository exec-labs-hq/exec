/**
 * Opaque, path-free agent-session contracts returned by native catalog commands.
 *
 * Native resolves provider sessions and working copies at action time. Renderer
 * state contains only snapshot-scoped identifiers and native-approved tickets.
 */

export type AgentSessionReason =
  | 'source_unavailable'
  | 'source_permission_denied'
  | 'source_changed'
  | 'source_format_changed'
  | 'source_limited'
  | 'repository_unavailable'
  | 'working_copy_unavailable'
  | 'resume_unsupported'
  | 'destination_unavailable'
  | 'catalog_changed'
  | 'timed_out'
  | 'internal';

export type AgentSessionStatus =
  | 'uninitialized'
  | 'ready'
  | 'empty'
  | 'partial'
  | 'failed'
  | 'changed';

export type IntegrationCoverageState =
  | 'ready'
  | 'no_local_history'
  | 'no_recent_activity'
  | 'no_matching_project'
  | 'unsupported_history'
  | 'unsupported_version'
  | 'permission_needed'
  | 'partial'
  | 'limited'
  | 'timed_out'
  | 'unavailable';

export interface IntegrationCoverage {
  integrationId: string;
  displayName: string;
  state: IntegrationCoverageState;
  recordsExamined: number;
  recordsAdmitted: number;
  recordsOmitted: number;
  stale: boolean;
}

export interface AgentSessionSummary {
  id: string;
  origin: 'exec' | 'provider';
  experience: 'managed' | 'terminal';
  agentId: string;
  title: string;
  updatedAt: number;
  resume: 'available' | 'unavailable';
  resumeReason: AgentSessionReason | null;
  workingCopyLabel: string | null;
  canContinue: boolean;
  stale: boolean;
}

export interface AgentSessionCatalogPage {
  repositoryId: string;
  generation: number;
  status: AgentSessionStatus;
  rows: AgentSessionSummary[];
  coverage: IntegrationCoverage[];
  nextCursor: string | null;
  updatedAt: number | null;
  reason: AgentSessionReason | null;
  total: number;
}

export interface AgentSessionResumeOutcome {
  kind: 'terminal';
  ticketId: string;
  threadId: string;
  title: string;
  agentId: string;
  agentName: string;
  icon: string;
}

/** A single-use native handover ticket. No transcript content reaches the renderer. */
export type AgentSessionContinueOutcome =
  | { kind: 'managed'; harnessId: string; ticketId: string; displayText: string }
  | { kind: 'terminal'; agentId: string; agentName: string; icon: string; ticketId: string };
