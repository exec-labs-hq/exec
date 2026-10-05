//! V62: chat and terminal Runs stand alone.
//!
//! A hidden `chat` Goal existed only to give a conversation's Run a parent.
//! The Run now carries no Goal, so `runs.goal_id` becomes nullable and every
//! hidden chat Goal leaves. A Goal that someone gave a schedule is a real Loop
//! and stays, with its Runs. `review` was never set and folds into `running`;
//! `needs_human` stays because terminal agents set it; `planning` is renamed
//! `queued`. The Goal key, priority, and origin leave.
//! A Loop Run may have no thread in any phase: a pursuit that pauses before its
//! work tree exists settles with none. A chat or terminal Run always has one.
//! `goals` and `runs` are rebuilt, so the runner suspends foreign keys.

pub(in crate::store) const SQL: &str = r#"
CREATE TABLE goals_v62(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL DEFAULT '',
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  objective TEXT NOT NULL DEFAULT '',
  schedule_json TEXT,
  schedule_state TEXT CHECK(schedule_state IN ('enabled', 'paused')),
  schedule_max_run_seconds INTEGER
    CHECK(schedule_max_run_seconds BETWEEN 60 AND 2592000),
  next_due_at_ms INTEGER,
  schedule_cursor_ms INTEGER,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  archived_at_ms INTEGER,
  UNIQUE(user_id, repository_id, slug),
  CHECK((schedule_json IS NULL) = (schedule_state IS NULL)),
  CHECK(schedule_json IS NULL OR schedule_max_run_seconds IS NOT NULL)
) STRICT;
INSERT INTO goals_v62(
  id,user_id,organization_id,repository_id,slug,title,objective,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,schedule_cursor_ms,
  version,created_at_ms,updated_at_ms,archived_at_ms
)
SELECT
  id,user_id,organization_id,repository_id,slug,title,objective,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,schedule_cursor_ms,
  version,created_at_ms,updated_at_ms,archived_at_ms
FROM goals
WHERE NOT (origin = 'chat' AND schedule_json IS NULL);

CREATE TABLE runs_v62(
  id TEXT PRIMARY KEY,
  goal_id TEXT REFERENCES goals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK(attempt_no > 0),
  trigger TEXT NOT NULL CHECK(trigger IN ('chat', 'schedule', 'manual')),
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
  goal_version INTEGER CHECK(goal_version IS NULL OR goal_version > 0),
  CHECK((phase = 'settled') = (outcome IS NOT NULL)),
  CHECK((goal_id IS NULL) = (goal_version IS NULL)),
  CHECK(thread_id IS NOT NULL OR goal_id IS NOT NULL),
  UNIQUE(goal_id, attempt_no)
) STRICT;
INSERT INTO runs_v62(
  id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,
  activation_key,scheduled_for_ms,thread_id,parent_conversation_id,reseat_count,
  phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,deadline_at_ms,
  started_at_ms,ended_at_ms,acknowledged_at_ms,version,created_at_ms,updated_at_ms,goal_version
)
SELECT
  run.id,
  CASE WHEN kept.id IS NULL THEN NULL ELSE run.goal_id END,
  run.user_id,run.organization_id,run.repository_id,
  run.attempt_no,
  run.trigger,run.activation_key,run.scheduled_for_ms,run.thread_id,
  run.parent_conversation_id,run.reseat_count,
  CASE run.phase WHEN 'planning' THEN 'queued'
                 WHEN 'review' THEN 'running'
                 ELSE run.phase END,
  run.outcome,run.brief_snapshot,run.max_run_seconds,run.report_timestamp_ms,
  run.deadline_at_ms,run.started_at_ms,run.ended_at_ms,run.acknowledged_at_ms,
  run.version,run.created_at_ms,run.updated_at_ms,
  CASE WHEN kept.id IS NULL THEN NULL ELSE run.goal_version END
FROM runs AS run
LEFT JOIN goals_v62 AS kept ON kept.id = run.goal_id;

CREATE TABLE goal_schedule_decisions_v62(
  id INTEGER PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  occurrence_ms INTEGER,
  decided_at_ms INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('admitted', 'skipped')),
  reason_code TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL
) STRICT;
INSERT INTO goal_schedule_decisions_v62(
  id,goal_id,occurrence_ms,decided_at_ms,decision,reason_code,run_id
)
SELECT id,goal_id,occurrence_ms,decided_at_ms,decision,reason_code,run_id
FROM goal_schedule_decisions
WHERE goal_id IN (SELECT id FROM goals_v62);

DROP TABLE goal_schedule_decisions;
DROP TABLE runs;
DROP TABLE goals;
ALTER TABLE goals_v62 RENAME TO goals;
ALTER TABLE runs_v62 RENAME TO runs;
ALTER TABLE goal_schedule_decisions_v62 RENAME TO goal_schedule_decisions;

CREATE UNIQUE INDEX runs_live_per_goal_idx
  ON runs(goal_id) WHERE goal_id IS NOT NULL AND phase <> 'settled';
CREATE UNIQUE INDEX runs_live_parent_idx ON runs(parent_conversation_id)
  WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL;
CREATE INDEX runs_board_idx ON runs(user_id, repository_id, phase, updated_at_ms);
CREATE INDEX runs_goal_idx ON runs(goal_id, attempt_no DESC) WHERE goal_id IS NOT NULL;
CREATE INDEX goal_schedule_decisions_goal_idx
  ON goal_schedule_decisions(goal_id, decided_at_ms DESC, id DESC);
"#;
