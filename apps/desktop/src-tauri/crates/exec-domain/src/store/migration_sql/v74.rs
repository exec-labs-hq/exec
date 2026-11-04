//! Personal Task roots keep the existing Run engine and execution records.
//! Referencing admission triggers are restored verbatim after the Run rebuild.
pub(in crate::store) const SQL: &str = r#"
DROP TRIGGER user_mcp_run_insert;
DROP TRIGGER user_mcp_run_update;
DROP TRIGGER user_mcp_attempt_insert;
DROP TRIGGER user_mcp_attempt_update;
DROP TRIGGER user_mcp_worker_update;
DROP TRIGGER user_mcp_external_insert;
DROP TRIGGER user_mcp_external_update;
DROP TRIGGER user_mcp_loop_thread;
DROP TRIGGER user_mcp_conversation_thread;

CREATE TABLE runs_v74(
  id TEXT PRIMARY KEY,
  loop_id TEXT REFERENCES "loops"(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT REFERENCES repositories(id) ON DELETE CASCADE,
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
  CHECK(repository_id IS NOT NULL OR trigger = 'chat'),
  UNIQUE(loop_id, attempt_no)
) STRICT;
INSERT INTO runs_v74 SELECT * FROM runs;
DROP TABLE runs;
ALTER TABLE runs_v74 RENAME TO runs;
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
CREATE TRIGGER mcp_external_work_retains_run BEFORE DELETE ON runs
 WHEN EXISTS(SELECT 1 FROM mcp_external_work WHERE run_id=OLD.id AND finished_at_ms IS NULL)
 BEGIN SELECT RAISE(ABORT,'An external operation has not finished.'); END;
CREATE TRIGGER user_mcp_run_insert AFTER INSERT ON runs WHEN NEW.trigger <> 'chat'
BEGIN
  DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.parent_conversation_id
    OR conversation_id IN(SELECT a.child_conversation_id FROM orchestration_worker_attempts AS a JOIN orchestration_workers AS w ON w.id=a.worker_id WHERE w.run_id=NEW.id);
END;
CREATE TRIGGER user_mcp_run_update AFTER UPDATE OF trigger,parent_conversation_id ON runs WHEN NEW.trigger <> 'chat'
BEGIN
  DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.parent_conversation_id
    OR conversation_id IN(SELECT a.child_conversation_id FROM orchestration_worker_attempts AS a JOIN orchestration_workers AS w ON w.id=a.worker_id WHERE w.run_id=NEW.id);
END;
CREATE TRIGGER user_mcp_attempt_insert AFTER INSERT ON orchestration_worker_attempts
WHEN EXISTS(SELECT 1 FROM orchestration_workers AS w JOIN runs AS r ON r.id=w.run_id
  WHERE w.id=NEW.worker_id AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat'))
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.child_conversation_id; END;
CREATE TRIGGER user_mcp_attempt_update AFTER UPDATE OF child_conversation_id,worker_id ON orchestration_worker_attempts
WHEN EXISTS(SELECT 1 FROM orchestration_workers AS w JOIN runs AS r ON r.id=w.run_id
  WHERE w.id=NEW.worker_id AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat'))
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.child_conversation_id; END;
CREATE TRIGGER user_mcp_worker_update AFTER UPDATE OF parent_worker_id,run_id ON orchestration_workers
WHEN NEW.parent_worker_id IS NOT NULL OR EXISTS(SELECT 1 FROM runs WHERE id=NEW.run_id AND trigger<>'chat')
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id IN(SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id=NEW.id); END;
CREATE TRIGGER user_mcp_external_insert AFTER INSERT ON mcp_conversation_capabilities WHEN NEW.external_session_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.conversation_id; END;
CREATE TRIGGER user_mcp_external_update AFTER UPDATE OF external_session_id,conversation_id ON mcp_conversation_capabilities WHEN NEW.external_session_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.conversation_id; END;
CREATE TRIGGER user_mcp_loop_thread AFTER UPDATE OF loop_id ON threads WHEN NEW.loop_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id IN(SELECT id FROM conversations WHERE thread_id=NEW.id); END;
CREATE TRIGGER user_mcp_conversation_thread AFTER UPDATE OF thread_id ON conversations
WHEN EXISTS(SELECT 1 FROM threads WHERE id=NEW.thread_id AND loop_id IS NOT NULL)
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.id; END;

ALTER TABLE conversations ADD COLUMN purpose TEXT CHECK(purpose IS NULL OR purpose = 'personal');
DROP INDEX threads_one_task_per_user_idx;
CREATE INDEX threads_task_per_user_idx ON threads(user_id) WHERE kind = 'task' AND deleted_at IS NULL;
"#;
