//! Account-owned, hash-only inbound MCP credentials and exact checkout grants.
pub(in crate::store) const SQL: &str = r#"
CREATE TABLE runs_v70(
  id TEXT PRIMARY KEY,
  loop_id TEXT REFERENCES "loops"(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK(attempt_no > 0),
  trigger TEXT NOT NULL CHECK(trigger IN ('chat', 'schedule', 'manual', 'external_mcp')),
  activation_key TEXT UNIQUE,
  scheduled_for_ms INTEGER,
  thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  reseat_count INTEGER NOT NULL DEFAULT 0 CHECK(reseat_count >= 0),
  phase TEXT NOT NULL CHECK(phase IN (
    'queued', 'preparing', 'running', 'needs_human', 'settled'
  )),
  outcome TEXT CHECK(outcome IN (
    'succeeded', 'failed', 'stopped', 'time_limit_exceeded'
  )),
  brief_snapshot TEXT NOT NULL,
  max_run_seconds INTEGER NOT NULL CHECK(max_run_seconds BETWEEN 60 AND 2592000),
  report_timestamp_ms INTEGER NOT NULL,
  deadline_at_ms INTEGER,
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  acknowledged_at_ms INTEGER,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  loop_version INTEGER CHECK(loop_version IS NULL OR loop_version > 0), pursuit_id TEXT, pursuit_deadline_at_ms INTEGER, resumes_pursuit_id TEXT, previous_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL, start_spec_json TEXT
  CHECK(start_spec_json IS NULL OR length(start_spec_json) <= 40960), start_spec_sha256 TEXT, start_attempt INTEGER NOT NULL DEFAULT 0, children_closed_at_ms INTEGER, verdict TEXT
  CHECK(verdict IS NULL OR verdict IN ('achieved','continue','blocked')), verdict_summary TEXT
  CHECK(verdict_summary IS NULL OR length(verdict_summary) <= 4096), verdict_at_ms INTEGER, reminder_count INTEGER NOT NULL DEFAULT 0
  CHECK(reminder_count BETWEEN 0 AND 2), pause_code TEXT, pause_summary TEXT
  CHECK(pause_summary IS NULL OR length(pause_summary) <= 400), pause_detail TEXT
  CHECK(pause_detail IS NULL OR length(pause_detail) <= 2048), message_seq INTEGER NOT NULL DEFAULT 0
  CHECK(message_seq >= 0), item_budget INTEGER NOT NULL DEFAULT 100
  CHECK(item_budget BETWEEN 1 AND 10000),
  external_session_id TEXT UNIQUE REFERENCES mcp_external_sessions(session_id) ON DELETE CASCADE,
  CHECK((phase = 'settled') = (outcome IS NOT NULL)),
  CHECK((loop_id IS NULL) = (loop_version IS NULL)),
  CHECK(thread_id IS NOT NULL OR loop_id IS NOT NULL),
  CHECK((trigger='external_mcp') = (external_session_id IS NOT NULL)),
  CHECK(trigger<>'external_mcp' OR (parent_conversation_id IS NULL AND loop_id IS NULL)),
  UNIQUE(loop_id, attempt_no)
) STRICT;
INSERT INTO runs_v70 SELECT *,NULL FROM runs;
DROP TABLE runs;
ALTER TABLE runs_v70 RENAME TO runs;
CREATE UNIQUE INDEX runs_live_parent_idx ON runs(parent_conversation_id)
  WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL;
CREATE INDEX runs_board_idx ON runs(user_id, repository_id, phase, updated_at_ms);
CREATE UNIQUE INDEX runs_live_per_loop_idx
  ON runs(loop_id) WHERE loop_id IS NOT NULL AND phase <> 'settled';
CREATE INDEX runs_loop_idx ON runs(loop_id, attempt_no DESC) WHERE loop_id IS NOT NULL;
CREATE INDEX runs_pursuit_idx ON runs(loop_id, pursuit_id, attempt_no)
  WHERE pursuit_id IS NOT NULL;
CREATE INDEX runs_deadline_idx ON runs(pursuit_deadline_at_ms)
  WHERE pursuit_deadline_at_ms IS NOT NULL AND phase <> 'settled';
CREATE TABLE orchestration_worker_attempts_v70(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  candidate_position INTEGER NOT NULL CHECK(candidate_position >= 0),
  interface_mode TEXT NOT NULL CHECK(interface_mode IN ('managed', 'terminal', 'external')),
  harness_id TEXT,
  model_id TEXT,
  child_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  terminal_slot_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('admitting', 'running', 'succeeded', 'failed', 'stopped')),
  failure_code TEXT,
  activity_state TEXT CHECK(activity_state IS NULL OR activity_state IN
    ('working', 'waiting_input', 'idle')),
  activity_at_ms INTEGER,
  may_have_mutated INTEGER NOT NULL CHECK(may_have_mutated IN (0, 1)),
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  model_effort TEXT CHECK(length(model_effort) BETWEEN 1 AND 64),
  external_session_id TEXT REFERENCES mcp_external_sessions(session_id) ON DELETE CASCADE,
  CHECK((interface_mode='external') = (harness_id IS NULL)),
  CHECK((interface_mode='external') = (external_session_id IS NOT NULL)),
  CHECK(interface_mode<>'external' OR (child_conversation_id IS NULL AND terminal_slot_id IS NULL)),
  PRIMARY KEY(worker_id, generation),
  CHECK((state IN ('succeeded', 'failed', 'stopped')) = (ended_at_ms IS NOT NULL))
) STRICT;
INSERT INTO orchestration_worker_attempts_v70 SELECT *,NULL FROM orchestration_worker_attempts;
DROP TABLE orchestration_worker_attempts;
ALTER TABLE orchestration_worker_attempts_v70 RENAME TO orchestration_worker_attempts;
CREATE INDEX orchestration_worker_attempts_conversation_idx
  ON orchestration_worker_attempts(child_conversation_id)
  WHERE child_conversation_id IS NOT NULL;
CREATE TABLE orchestration_queued_requests_v70(
  queue_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  title TEXT NOT NULL,
  requested_agent_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at_ms INTEGER NOT NULL,
  parent_worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE RESTRICT,
  tree_role TEXT CHECK(tree_role IS NULL OR tree_role IN ('orchestrator', 'worker'))
, parent_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE, name TEXT
  CHECK(name IS NULL OR length(name) BETWEEN 1 AND 32), isolation TEXT NOT NULL DEFAULT 'shared'
  CHECK(isolation IN ('shared','worktree')), base_commit_sha TEXT
  CHECK(base_commit_sha IS NULL OR length(base_commit_sha) = 40), depends_on_json TEXT NOT NULL DEFAULT '[]'
  CHECK(length(depends_on_json) <= 4096), spec_sha256 TEXT
  CHECK(spec_sha256 IS NULL OR length(spec_sha256) = 64), role_source TEXT NOT NULL DEFAULT 'builtin'
  CHECK(role_source IN ('builtin','settings','adhoc')), role_snapshot_json TEXT NOT NULL DEFAULT '{}'
  CHECK(length(role_snapshot_json) <= 49152), role_snapshot_sha256 TEXT
  CHECK(role_snapshot_sha256 IS NULL OR length(role_snapshot_sha256) = 64), item_key TEXT
  CHECK(item_key IS NULL OR length(item_key) = 64), request_sha256 TEXT
  CHECK(request_sha256 IS NULL OR length(request_sha256) = 64),
  CHECK(parent_conversation_id IS NOT NULL OR (parent_run_id IS NOT NULL AND parent_worker_id IS NOT NULL))
) STRICT;
INSERT INTO orchestration_queued_requests_v70 SELECT * FROM orchestration_queued_requests;
DROP TABLE orchestration_queued_requests;
ALTER TABLE orchestration_queued_requests_v70 RENAME TO orchestration_queued_requests;
CREATE INDEX orchestration_queued_requests_drain_idx
  ON orchestration_queued_requests(created_at_ms);
CREATE INDEX orchestration_queued_requests_parent_idx
  ON orchestration_queued_requests(parent_worker_id, created_at_ms)
  WHERE parent_worker_id IS NOT NULL;
CREATE INDEX orchestration_queued_requests_parent_run_idx
  ON orchestration_queued_requests(parent_run_id);

CREATE TABLE mcp_clients(
 connection_id TEXT PRIMARY KEY CHECK(length(connection_id) BETWEEN 8 AND 128),
 credential_hash TEXT NOT NULL CHECK(length(credential_hash)=64),
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 organization_id TEXT NOT NULL,
 account_epoch INTEGER NOT NULL CHECK(account_epoch >= 0),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 100),
 client_kind TEXT NOT NULL CHECK(length(client_kind) BETWEEN 1 AND 64),
 project_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
 thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 workspace_path TEXT NOT NULL CHECK(length(workspace_path) BETWEEN 1 AND 4096),
 policy_json TEXT NOT NULL CHECK(json_valid(policy_json) AND length(policy_json)<=4096),
 grant_revision INTEGER NOT NULL DEFAULT 1 CHECK(grant_revision > 0),
 expires_at_ms INTEGER NOT NULL,
 revoked_at_ms INTEGER,
 created_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX mcp_clients_owner ON mcp_clients(user_id,organization_id,created_at_ms);
CREATE TABLE mcp_external_sessions(
 session_id TEXT PRIMARY KEY,
 connection_id TEXT NOT NULL REFERENCES mcp_clients(connection_id) ON DELETE CASCADE,
 grant_revision INTEGER NOT NULL,
 policy_json TEXT NOT NULL CHECK(json_valid(policy_json) AND length(policy_json)<=4096),
 expires_at_ms INTEGER NOT NULL,
 created_at_ms INTEGER NOT NULL,
 ended_at_ms INTEGER,
 run_id TEXT UNIQUE REFERENCES runs(id) ON DELETE SET NULL,
 root_worker_id TEXT UNIQUE REFERENCES orchestration_workers(id) ON DELETE SET NULL
) STRICT;
CREATE INDEX mcp_external_sessions_live ON mcp_external_sessions(connection_id)
 WHERE ended_at_ms IS NULL;
ALTER TABLE mcp_conversation_capabilities ADD COLUMN external_session_id TEXT
 REFERENCES mcp_external_sessions(session_id) ON DELETE CASCADE;
CREATE TABLE mcp_external_work(
 receipt_id TEXT PRIMARY KEY,
 external_session_id TEXT NOT NULL REFERENCES mcp_external_sessions(session_id) ON DELETE CASCADE,
 run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
 native_connection_id TEXT NOT NULL CHECK(length(native_connection_id) BETWEEN 1 AND 128),
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 account_epoch INTEGER NOT NULL CHECK(account_epoch>=0),
 created_at_ms INTEGER NOT NULL,
 finished_at_ms INTEGER,
 uncertain_at_ms INTEGER
) STRICT;
CREATE INDEX mcp_external_work_pending ON mcp_external_work(run_id,native_connection_id)
 WHERE finished_at_ms IS NULL;
CREATE TRIGGER mcp_external_work_retains_session BEFORE DELETE ON mcp_external_sessions
 WHEN EXISTS(SELECT 1 FROM mcp_external_work WHERE external_session_id=OLD.session_id AND finished_at_ms IS NULL)
 BEGIN SELECT RAISE(ABORT,'An external operation has not finished.'); END;
CREATE TRIGGER mcp_external_work_retains_run BEFORE DELETE ON runs
 WHEN EXISTS(SELECT 1 FROM mcp_external_work WHERE run_id=OLD.id AND finished_at_ms IS NULL)
 BEGIN SELECT RAISE(ABORT,'An external operation has not finished.'); END;
"#;
