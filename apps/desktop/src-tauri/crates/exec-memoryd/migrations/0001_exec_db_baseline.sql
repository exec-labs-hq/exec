-- Derived from sqlite_master after applying the frozen memory migrations 0001-0019.

-- Existing Exec tables and schema_migrations are never modified.

CREATE TABLE curation_checkpoints(
  job_id TEXT PRIMARY KEY REFERENCES sync_queue(id) ON DELETE CASCADE,
  chat_fingerprint TEXT NOT NULL,
  stage TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE ingest_gaps(
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  native_session_id TEXT,
  reason_code TEXT NOT NULL,
  range_start INTEGER,
  range_end INTEGER,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE judge_usage(
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0,
  search_calls INTEGER NOT NULL DEFAULT 0,
  cost_usd TEXT NOT NULL DEFAULT '0'
);

CREATE TABLE judgments(
  input_fingerprint TEXT PRIMARY KEY,
  rubric_id TEXT NOT NULL,
  rubric_hash TEXT NOT NULL,
  resolved_model TEXT NOT NULL,
  answer_json TEXT NOT NULL,
  cost_usd TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE memory_candidates(
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL,
  scope_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  origin TEXT NOT NULL,
  confidence REAL NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
, labels TEXT NOT NULL DEFAULT '', applies_when TEXT, refs_json TEXT NOT NULL DEFAULT '[]', source_trajectory_id TEXT
  REFERENCES trajectories(id), scores_json TEXT, relation TEXT
  CHECK(relation IN ('new', 'adds_detail', 'replaces', 'possible_duplicate')), target_memory_id TEXT
  , writer_harness_id TEXT);

CREATE TABLE memory_evidence(
  id TEXT PRIMARY KEY,
  memory_id TEXT,
  candidate_id TEXT REFERENCES memory_candidates(id) ON DELETE CASCADE,
  trajectory_id TEXT REFERENCES trajectories(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES trajectory_events(id) ON DELETE CASCADE,
  summary TEXT NOT NULL
);

CREATE TABLE memory_feedback(
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  rating TEXT NOT NULL,
  note TEXT,
  context_fingerprint TEXT,
  created_at INTEGER NOT NULL
, author TEXT NOT NULL DEFAULT 'unknown'
  CHECK(author IN ('person', 'agent', 'unknown')));

CREATE TABLE memory_projects(
  project_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE memory_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE source_cursors(
  source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  cursor_kind TEXT NOT NULL,
  cursor_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE source_status(
  source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  coverage TEXT NOT NULL,
  diagnostic_code TEXT,
  discovered_count INTEGER,
  imported_count INTEGER,
  stored_bytes INTEGER,
  last_checked_at INTEGER
);

CREATE TABLE sources(
  id TEXT PRIMARY KEY,
  harness_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  root_fingerprint TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  content_level TEXT NOT NULL DEFAULT 'tools_and_output',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(harness_id, source_kind, root_fingerprint)
);

CREATE TABLE sync_queue(
  id TEXT PRIMARY KEY,
  work_kind TEXT NOT NULL,
  source_id TEXT REFERENCES sources(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  not_before INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expiry INTEGER,
  completed_units INTEGER,
  total_units INTEGER,
  diagnostic_code TEXT,
  payload_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
, subject_id TEXT, chat_fingerprint TEXT, stage TEXT, blocked_reason TEXT, last_error_at INTEGER, result_json TEXT, report_token TEXT);

CREATE TABLE trajectories(
  id TEXT PRIMARY KEY,
  os_user_namespace TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  project_id TEXT,
  workspace_path_hash TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT NOT NULL,
  coverage TEXT NOT NULL,
  title TEXT NOT NULL, scan_points INTEGER, last_event_at INTEGER, completed_hint_at INTEGER, judged_event_count INTEGER, judged_fingerprint TEXT, judgement_json TEXT, judged_at INTEGER,
  UNIQUE(os_user_namespace, harness_id, native_session_id)
);

CREATE TABLE trajectory_events(
  id TEXT PRIMARY KEY,
  trajectory_id TEXT NOT NULL REFERENCES trajectories(id) ON DELETE CASCADE,
  logical_key TEXT NOT NULL,
  revision_hash TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  event_kind TEXT NOT NULL,
  role TEXT,
  tool_name TEXT,
  content_redacted TEXT,
  metadata_json TEXT,
  content_hash TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, story_role TEXT, story_role_source TEXT
  CHECK(story_role_source IN ('code', 'jev')),
  UNIQUE(trajectory_id, logical_key, revision_hash)
);

CREATE VIRTUAL TABLE trajectory_fts USING fts5(
  trajectory_id UNINDEXED,
  event_id UNINDEXED,
  title,
  content_text,
  tokenize = 'unicode61'
);

CREATE TABLE writer_usage(
  day TEXT PRIMARY KEY,
  runs INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX idx_sync_queue_active_curate
  ON sync_queue(subject_id)
  WHERE work_kind = 'curate_trajectory'
    AND status IN ('queued', 'leased', 'running', 'blocked');

CREATE UNIQUE INDEX idx_sync_queue_active_reconcile
  ON sync_queue(source_id)
  WHERE work_kind = 'reconcile_source' AND status IN ('queued', 'leased', 'running', 'retry_wait');

CREATE INDEX idx_sync_queue_schedule
  ON sync_queue(status, not_before, priority DESC, created_at ASC);

CREATE INDEX memory_candidates_status_idx ON memory_candidates(status, created_at);

CREATE INDEX memory_evidence_candidate_idx ON memory_evidence(candidate_id);

CREATE INDEX memory_evidence_memory_idx ON memory_evidence(memory_id);

CREATE INDEX memory_feedback_memory_idx ON memory_feedback(memory_id);

CREATE UNIQUE INDEX memory_feedback_person_idx
  ON memory_feedback(memory_id) WHERE author = 'person';

CREATE INDEX trajectories_harness_idx ON trajectories(harness_id, started_at);

CREATE INDEX trajectories_project_idx ON trajectories(project_id, started_at);

CREATE INDEX trajectories_scan_idx
  ON trajectories(judged_at, ended_at);

CREATE INDEX trajectory_events_trajectory_idx ON trajectory_events(trajectory_id, sequence);

CREATE TRIGGER candidates_project_scope_insert
BEFORE INSERT ON memory_candidates
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;

CREATE TRIGGER candidates_project_scope_update
BEFORE UPDATE OF scope_kind, scope_id ON memory_candidates
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;

CREATE TABLE memory_usage(
 memory_id TEXT PRIMARY KEY,
 helpful_count INTEGER NOT NULL DEFAULT 0,
 harmful_count INTEGER NOT NULL DEFAULT 0,
 confirmed_count INTEGER NOT NULL DEFAULT 0,
 last_used_at INTEGER
);

CREATE TABLE memory_project_roots(
 project_id TEXT NOT NULL,
 root_path TEXT NOT NULL,
 last_seen_at INTEGER NOT NULL,
 PRIMARY KEY(project_id,root_path)
);

CREATE TABLE memory_runtime_config(
 id INTEGER PRIMARY KEY CHECK(id=1),
 notes_root TEXT NOT NULL,
 recovery_root TEXT NOT NULL
);

CREATE TABLE memory_audit_events(
 id TEXT PRIMARY KEY,
 memory_id TEXT NOT NULL,
 operation_id TEXT UNIQUE,
 action TEXT NOT NULL,
 actor_kind TEXT NOT NULL,
 actor_harness_id TEXT,
 via TEXT NOT NULL,
 detail_json TEXT,
 created_at INTEGER NOT NULL
);

CREATE INDEX memory_audit_events_memory_idx ON memory_audit_events(memory_id,created_at);

CREATE TABLE memory_write_operations(
 operation_id TEXT PRIMARY KEY,
 kind TEXT NOT NULL,
 intent_json TEXT NOT NULL,
 stage INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'prepared',
 result_json TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);

CREATE TABLE memory_operation_receipts(
 operation_id TEXT PRIMARY KEY REFERENCES memory_write_operations(operation_id),
 result_json TEXT NOT NULL,
 completed_at INTEGER NOT NULL
);
