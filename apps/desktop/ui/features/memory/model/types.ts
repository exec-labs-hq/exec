/** Domain types mirroring exec-memory-protocol models and operations. */
import type { ChatProcessing } from './chat-processing.js';

export type MemoryScopeKind = 'project' | 'user_global';

export type MemoryStatus = 'active' | 'archived' | 'superseded';

export type MemoryListStatus = 'active' | 'archived' | 'all';

export type ActorKind = 'agent' | 'user';

export interface MemoryActor {
  kind: ActorKind;
  harness_id?: string | null;
}

export type MemoryEventAction =
  | 'created'
  | 'extended'
  | 'confirmed'
  | 'edited'
  | 'replaced'
  | 'archived'
  | 'restored'
  | 'blocked_attempt'
  | 'recovery_resolved';

export type MemoryEventVia = 'mcp' | 'ui' | 'scan_review';

export interface MemoryEvent {
  id: string;
  action: MemoryEventAction;
  actor: MemoryActor;
  via: MemoryEventVia;
  detail?: Record<string, unknown> | null;
  created_at: number;
}

export type CandidateStatus = 'pending' | 'approved' | 'dismissed';

export type CandidateOrigin = 'scan';

/** How strongly the session's own events back a suggestion; decided by the memory service. */
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type CandidateRelation = 'new' | 'adds_detail' | 'replaces';

export type FeedbackRating = 'helpful' | 'harmful' | 'incorrect' | 'outdated';

export * from './source-types.js';

export type CoverageLevel = 'complete' | 'partial' | 'metadata_only' | 'unavailable';

export type ServiceHealth = 'ready' | 'syncing' | 'degraded' | 'unavailable';

export interface NoteReadRef {
  read_token: string;
  revision: number;
  content_hash: string;
}

export interface MemoryRecord {
  path?: string | null;
  read_ref?: NoteReadRef | null;
  id: string;
  scope_kind: MemoryScopeKind;
  scope_id?: string | null;
  title: string;
  body: string;
  labels: string[];
  applies_when?: string | null;
  refs: string[];
  status: MemoryStatus;
  revision: number;
  confirmed_count: number;
  archived_at?: number | null;
  superseded_by?: string | null;
  created_by: MemoryActor;
  helpful_count: number;
  harmful_count: number;
  created_at: number;
  updated_at: number;
  last_used_at?: number | null;
}

export interface MemoryEvidenceItem {
  id: string;
  memory_id?: string | null;
  candidate_id?: string | null;
  trajectory_id?: string | null;
  event_id?: string | null;
  summary: string;
  excerpt?: string | null;
  role?: string | null;
  tool_name?: string | null;
  harness_id?: string | null;
  occurred_at?: number | null;
}

export interface MemorySearchResultItem {
  path?: string | null;
  read_ref?: NoteReadRef | null;
  memory_id: string;
  title: string;
  body: string;
  labels: string[];
  applies_when?: string | null;
  scope: MemoryScopeKind;
  scope_id?: string | null;
  project_name?: string | null;
  why_matched: string[];
  updated_at: number;
  score: number;
}

export interface MemorySearchPage {
  results: MemorySearchResultItem[];
  next_cursor?: string | null;
  truncated: boolean;
  total_matches: number;
  refine_hint?: string | null;
  known_labels: string[];
  reranked: boolean;
  project?: ProjectSummary | null;
}

export interface ProjectSummary {
  project_id: string;
  /** Authorized configured repository identities supplied by the native UI adapter. */
  scope_aliases?: string[];
  display_name: string;
  memory_count: number;
  candidate_count: number;
  trajectory_count: number;
  processing_count: number;
}

export interface MemoryDetail {
  memory: MemoryRecord;
  evidence: MemoryEvidenceItem[];
  events: MemoryEvent[];
  person_feedback?: FeedbackRating | null;
  recovery_conflicts?: import('./recovery.js').MemoryRecoveryConflict[];
}

export interface MemoryListCounts {
  active: number;
  archived: number;
  all: number;
}

export interface MemoryPage {
  memories: MemoryRecord[];
  counts: MemoryListCounts;
  next_cursor?: string | null;
}

export interface MemoryCandidateRecord {
  id: string;
  scope_kind: MemoryScopeKind;
  scope_id?: string | null;
  title: string;
  body: string;
  labels: string[];
  applies_when?: string | null;
  refs: string[];
  status: CandidateStatus;
  origin: CandidateOrigin;
  confidence: number;
  confidence_level: ConfidenceLevel;
  created_at: number;
  reviewed_at?: number | null;
  source_trajectory_id?: string | null;
  relation: CandidateRelation;
  target_memory_id?: string | null;
  writer_harness_id?: string | null;
  scores?: Record<string, unknown> | null;
}

export interface CandidatePage {
  candidates: MemoryCandidateRecord[];
  next_cursor?: string | null;
}

export interface CandidateDetail {
  candidate: MemoryCandidateRecord;
  evidence: MemoryEvidenceItem[];
}

export interface TrajectoryRecord {
  id: string;
  harness_id: string;
  native_session_id: string;
  project_id?: string | null;
  started_at: number;
  ended_at?: number | null;
  outcome: string;
  coverage: CoverageLevel;
  title: string;
  summary?: string | null;
  visible_event_count: number;
  scan_points?: number | null;
  judgement?: unknown | null;
  judged_at?: number | null;
  /** Where memory processing stands for this chat. */
  processing?: ChatProcessing | null;
}

export interface TrajectoryEventRecord {
  id: string;
  trajectory_id: string;
  logical_key: string;
  sequence: number;
  occurred_at: number;
  event_kind: string;
  role?: string | null;
  tool_name?: string | null;
  content_redacted?: string | null;
  result_summary?: string | null;
  outcome?: string | null;
  truncated: boolean;
  story_role?: string | null;
  story_role_source?: string | null;
}

export interface TrajectoryPage {
  trajectories: TrajectoryRecord[];
  next_cursor?: string | null;
}

export interface TrajectoryDetail {
  /** Sent with the first page only. */
  trajectory?: TrajectoryRecord | null;
  events: TrajectoryEventRecord[];
  next_cursor?: string | null;
}

export interface ImportStatus {
  source_id: string;
  phase: string;
  completed_units?: number | null;
  total_units?: number | null;
  is_terminal: boolean;
  error?: string | null;
}

export type SyncJobStatus =
  | 'queued'
  | 'leased'
  | 'running'
  | 'retry_wait'
  | 'complete'
  | 'failed'
  | 'cancelled';

export interface SourceSyncState {
  source_id: string;
  harness_id: string;
  status: SyncJobStatus;
  reason: string;
  completed_units?: number | null;
  total_units?: number | null;
  diagnostic_code?: string | null;
  updated_at: number;
}

export interface AggregateSyncStatus {
  is_syncing: boolean;
  active_sources_count: number;
  queued_sources_count: number;
  completed_sources_count: number;
  failed_sources_count: number;
  last_completed_sync_at?: number | null;
  sources: SourceSyncState[];
}

export interface MemoryOverview {
  health: ServiceHealth;
  pending_candidate_count: number;
  total_stored_bytes: number;
  active_memory_count: number;
  total_trajectory_count: number;
  sync_state?: AggregateSyncStatus | null;
  queued_source_count?: number | null;
  last_successful_sync_at?: number | null;
  processing_count?: number | null;
  attention_count?: number | null;
}
