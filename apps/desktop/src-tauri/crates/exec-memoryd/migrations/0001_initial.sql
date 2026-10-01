-- 0001_initial.sql
CREATE TABLE IF NOT EXISTS schema_migrations(
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sources(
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

CREATE TABLE IF NOT EXISTS source_cursors(
  source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  cursor_kind TEXT NOT NULL,
  cursor_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS source_status(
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

CREATE TABLE IF NOT EXISTS trajectories(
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
  title TEXT NOT NULL,
  UNIQUE(os_user_namespace, harness_id, native_session_id)
);
CREATE INDEX IF NOT EXISTS trajectories_project_idx ON trajectories(project_id, started_at);
CREATE INDEX IF NOT EXISTS trajectories_harness_idx ON trajectories(harness_id, started_at);

CREATE TABLE IF NOT EXISTS trajectory_events(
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
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(trajectory_id, logical_key, revision_hash)
);
CREATE INDEX IF NOT EXISTS trajectory_events_trajectory_idx ON trajectory_events(trajectory_id, sequence);

CREATE TABLE IF NOT EXISTS ingest_gaps(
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

CREATE TABLE IF NOT EXISTS memory_candidates(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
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
);
CREATE INDEX IF NOT EXISTS memory_candidates_status_idx ON memory_candidates(status, created_at);

CREATE TABLE IF NOT EXISTS memories(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scope_kind TEXT NOT NULL,
  scope_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  helpful_count INTEGER NOT NULL DEFAULT 0,
  harmful_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS memories_scope_idx ON memories(scope_kind, scope_id, status);

CREATE TABLE IF NOT EXISTS memory_evidence(
  id TEXT PRIMARY KEY,
  memory_id TEXT REFERENCES memories(id) ON DELETE CASCADE,
  candidate_id TEXT REFERENCES memory_candidates(id) ON DELETE CASCADE,
  trajectory_id TEXT REFERENCES trajectories(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES trajectory_events(id) ON DELETE CASCADE,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_evidence_memory_idx ON memory_evidence(memory_id);
CREATE INDEX IF NOT EXISTS memory_evidence_candidate_idx ON memory_evidence(candidate_id);

CREATE TABLE IF NOT EXISTS memory_feedback(
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  rating TEXT NOT NULL,
  note TEXT,
  context_fingerprint TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_feedback_memory_idx ON memory_feedback(memory_id);
