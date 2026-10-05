//! V61: plans stand alone.
//!
//! The plan folder a chat wrote moves out of `goals.plan_folder` into
//! `plan_sessions`, and the `plan` origin and trigger collapse into `chat`.
//! `goals` and `runs` are rebuilt, so the runner suspends foreign keys.

pub(in crate::store) const SQL: &str = r#"
CREATE TABLE plan_sessions(
  conversation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  plan_folder TEXT NOT NULL CHECK(length(plan_folder) BETWEEN 6 AND 54),
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX plan_sessions_folder_idx
  ON plan_sessions(user_id, repository_id, plan_folder, created_at_ms DESC);
CREATE INDEX plan_sessions_thread_idx ON plan_sessions(thread_id, created_at_ms DESC);

INSERT INTO plan_sessions(
  conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms
)
SELECT run.parent_conversation_id, goal.user_id, goal.repository_id, goal.plan_folder,
       run.thread_id, goal.updated_at_ms
FROM goals AS goal
JOIN runs AS run ON run.goal_id = goal.id AND run.parent_conversation_id IS NOT NULL
WHERE goal.plan_folder IS NOT NULL
  AND run.created_at_ms = (
    SELECT MAX(newer.created_at_ms) FROM runs AS newer
    WHERE newer.goal_id = goal.id AND newer.parent_conversation_id IS NOT NULL
  )
GROUP BY run.parent_conversation_id;

CREATE TABLE goals_v61(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL DEFAULT '',
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  objective TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK(origin IN ('chat', 'schedule')),
  schedule_json TEXT,
  schedule_state TEXT CHECK(schedule_state IN ('enabled', 'paused')),
  schedule_max_run_seconds INTEGER
    CHECK(schedule_max_run_seconds BETWEEN 60 AND 2592000),
  next_due_at_ms INTEGER,
  schedule_cursor_ms INTEGER,
  priority TEXT NOT NULL DEFAULT 'none'
    CHECK(priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  archived_at_ms INTEGER,
  UNIQUE(user_id, repository_id, slug),
  UNIQUE(repository_id, key),
  CHECK((schedule_json IS NULL) = (schedule_state IS NULL)),
  CHECK(schedule_json IS NULL OR schedule_max_run_seconds IS NOT NULL)
) STRICT;
INSERT INTO goals_v61(
  id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,schedule_cursor_ms,
  priority,version,created_at_ms,updated_at_ms,archived_at_ms
)
SELECT
  id,user_id,organization_id,repository_id,slug,key,title,objective,
  CASE origin WHEN 'plan' THEN 'chat' ELSE origin END,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,schedule_cursor_ms,
  priority,version,created_at_ms,updated_at_ms,archived_at_ms
FROM goals;

CREATE TABLE runs_v61(
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK(attempt_no > 0),
  trigger TEXT NOT NULL CHECK(trigger IN ('chat', 'schedule', 'manual')),
  activation_key TEXT UNIQUE,
  scheduled_for_ms INTEGER,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  reseat_count INTEGER NOT NULL DEFAULT 0 CHECK(reseat_count >= 0),
  phase TEXT NOT NULL CHECK(phase IN (
    'planning', 'preparing', 'running', 'needs_human', 'review', 'settled'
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
  goal_version INTEGER NOT NULL DEFAULT 1 CHECK(goal_version > 0),
  CHECK((phase = 'settled') = (outcome IS NOT NULL)),
  UNIQUE(goal_id, attempt_no)
) STRICT;
INSERT INTO runs_v61(
  id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,
  activation_key,scheduled_for_ms,thread_id,parent_conversation_id,reseat_count,
  phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,deadline_at_ms,
  started_at_ms,ended_at_ms,acknowledged_at_ms,version,created_at_ms,updated_at_ms,goal_version
)
SELECT
  id,goal_id,user_id,organization_id,repository_id,attempt_no,
  CASE trigger WHEN 'plan' THEN 'chat' ELSE trigger END,
  activation_key,scheduled_for_ms,thread_id,parent_conversation_id,reseat_count,
  phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,deadline_at_ms,
  started_at_ms,ended_at_ms,acknowledged_at_ms,version,created_at_ms,updated_at_ms,goal_version
FROM runs;

CREATE TABLE goal_schedule_decisions_v61(
  id INTEGER PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  occurrence_ms INTEGER,
  decided_at_ms INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('admitted', 'skipped')),
  reason_code TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL
) STRICT;
INSERT INTO goal_schedule_decisions_v61(
  id,goal_id,occurrence_ms,decided_at_ms,decision,reason_code,run_id
)
SELECT id,goal_id,occurrence_ms,decided_at_ms,decision,reason_code,run_id
FROM goal_schedule_decisions;

DROP TABLE goal_schedule_decisions;
DROP TABLE runs;
DROP TABLE goals;
ALTER TABLE goals_v61 RENAME TO goals;
ALTER TABLE runs_v61 RENAME TO runs;
ALTER TABLE goal_schedule_decisions_v61 RENAME TO goal_schedule_decisions;

CREATE UNIQUE INDEX runs_live_per_goal_idx ON runs(goal_id) WHERE phase <> 'settled';
CREATE UNIQUE INDEX runs_live_parent_idx ON runs(parent_conversation_id)
  WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL;
CREATE INDEX runs_board_idx ON runs(user_id, repository_id, phase, updated_at_ms);
CREATE INDEX runs_goal_idx ON runs(goal_id, attempt_no DESC);
CREATE INDEX goal_schedule_decisions_goal_idx
  ON goal_schedule_decisions(goal_id, decided_at_ms DESC, id DESC);
"#;
