//! V65: Loop completion, budget, agent, workspace, pause, and reports.
//!
//! Additive only: columns, indexes, one event table, one report table, and
//! the rewrite of the stored schedule from one `localTime` to a list of
//! `times`. Nothing is rebuilt.

pub(in crate::store) const SQL: &str = r#"
ALTER TABLE loops ADD COLUMN harness_id TEXT;
ALTER TABLE loops ADD COLUMN model_id TEXT;
ALTER TABLE loops ADD COLUMN effort TEXT;
ALTER TABLE loops ADD COLUMN plan_policy TEXT NOT NULL DEFAULT 'agent'
  CHECK(plan_policy IN ('none','agent'));
ALTER TABLE loops ADD COLUMN plan_ref TEXT
  CHECK(plan_ref IS NULL OR length(plan_ref) BETWEEN 6 AND 54);
ALTER TABLE loops ADD COLUMN delete_workspace_on_achieved INTEGER NOT NULL DEFAULT 1
  CHECK(delete_workspace_on_achieved IN (0,1));
ALTER TABLE loops ADD COLUMN completed_at_ms INTEGER;
ALTER TABLE loops ADD COLUMN pause_source TEXT
  CHECK(pause_source IS NULL OR pause_source IN ('user','system'));
ALTER TABLE loops ADD COLUMN pause_reason TEXT;
ALTER TABLE loops ADD COLUMN paused_pursuit_id TEXT;

UPDATE loops SET schedule_json = json_object(
  'times', json_array(json_extract(schedule_json,'$.localTime')),
  'weekdays', json_extract(schedule_json,'$.weekdays'),
  'timezone', json_extract(schedule_json,'$.timezone'))
WHERE schedule_json IS NOT NULL;

ALTER TABLE runs ADD COLUMN pursuit_id TEXT;
ALTER TABLE runs ADD COLUMN pursuit_deadline_at_ms INTEGER;
ALTER TABLE runs ADD COLUMN resumes_pursuit_id TEXT;
ALTER TABLE runs ADD COLUMN previous_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE runs ADD COLUMN start_spec_json TEXT
  CHECK(start_spec_json IS NULL OR length(start_spec_json) <= 40960);
ALTER TABLE runs ADD COLUMN start_spec_sha256 TEXT;
ALTER TABLE runs ADD COLUMN start_attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN children_closed_at_ms INTEGER;
ALTER TABLE runs ADD COLUMN verdict TEXT
  CHECK(verdict IS NULL OR verdict IN ('achieved','continue','blocked'));
ALTER TABLE runs ADD COLUMN verdict_summary TEXT
  CHECK(verdict_summary IS NULL OR length(verdict_summary) <= 4096);
ALTER TABLE runs ADD COLUMN verdict_at_ms INTEGER;
ALTER TABLE runs ADD COLUMN reminder_count INTEGER NOT NULL DEFAULT 0
  CHECK(reminder_count BETWEEN 0 AND 2);
ALTER TABLE runs ADD COLUMN pause_code TEXT;
ALTER TABLE runs ADD COLUMN pause_summary TEXT
  CHECK(pause_summary IS NULL OR length(pause_summary) <= 400);
ALTER TABLE runs ADD COLUMN pause_detail TEXT
  CHECK(pause_detail IS NULL OR length(pause_detail) <= 2048);
-- A Run that began before pursuits existed is a pursuit of one.
UPDATE runs SET pursuit_id = id WHERE loop_id IS NOT NULL;
CREATE INDEX runs_pursuit_idx ON runs(loop_id, pursuit_id, attempt_no)
  WHERE pursuit_id IS NOT NULL;
CREATE INDEX runs_deadline_idx ON runs(pursuit_deadline_at_ms)
  WHERE pursuit_deadline_at_ms IS NOT NULL AND phase <> 'settled';

ALTER TABLE threads ADD COLUMN loop_id TEXT REFERENCES loops(id) ON DELETE SET NULL;
CREATE INDEX threads_loop_idx ON threads(loop_id) WHERE loop_id IS NOT NULL;

ALTER TABLE orchestration_queued_requests
  ADD COLUMN parent_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE;
UPDATE orchestration_queued_requests SET parent_run_id = (
  SELECT run.id FROM runs AS run
  WHERE run.parent_conversation_id = orchestration_queued_requests.parent_conversation_id
    AND run.phase <> 'settled'
  ORDER BY run.attempt_no DESC LIMIT 1
);
CREATE INDEX orchestration_queued_requests_parent_run_idx
  ON orchestration_queued_requests(parent_run_id);

CREATE TABLE loop_run_events(
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  at_ms INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 32),
  code TEXT,
  text TEXT NOT NULL CHECK(length(text) <= 400),
  PRIMARY KEY(run_id, seq)
) STRICT;

CREATE TABLE loop_run_reports(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  markdown TEXT NOT NULL CHECK(length(markdown) BETWEEN 1 AND 65536),
  created_at_ms INTEGER NOT NULL
) STRICT;
"#;
