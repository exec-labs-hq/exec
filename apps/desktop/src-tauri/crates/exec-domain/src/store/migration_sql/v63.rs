//! V63: Goals become Loops.
//!
//! Renames only, so nothing is rebuilt and no row moves. SQLite rewrites the
//! foreign keys, indexes, and CHECKs that mention a renamed table or column.
//! Existing row ids keep their `goal_` prefix and nothing parses the prefix.

pub(in crate::store) const SQL: &str = r#"
ALTER TABLE goals RENAME TO loops;
ALTER TABLE loops RENAME COLUMN objective TO goal;
ALTER TABLE loops RENAME COLUMN title TO name;
ALTER TABLE loops RENAME COLUMN schedule_max_run_seconds TO time_limit_seconds;
ALTER TABLE runs RENAME COLUMN goal_id TO loop_id;
ALTER TABLE runs RENAME COLUMN goal_version TO loop_version;
ALTER TABLE goal_schedule_availability RENAME TO loop_schedule_availability;
ALTER TABLE goal_schedule_decisions RENAME TO loop_schedule_decisions;
ALTER TABLE loop_schedule_decisions RENAME COLUMN goal_id TO loop_id;

DROP INDEX runs_live_per_goal_idx;
CREATE UNIQUE INDEX runs_live_per_loop_idx
  ON runs(loop_id) WHERE loop_id IS NOT NULL AND phase <> 'settled';
DROP INDEX runs_goal_idx;
CREATE INDEX runs_loop_idx ON runs(loop_id, attempt_no DESC) WHERE loop_id IS NOT NULL;
DROP INDEX goal_schedule_decisions_goal_idx;
CREATE INDEX loop_schedule_decisions_loop_idx
  ON loop_schedule_decisions(loop_id, decided_at_ms DESC, id DESC);

UPDATE notifications
SET source = 'loops',
    kind = replace(kind, 'goals.run.', 'loops.run.'),
    dedupe_key = replace(dedupe_key, 'goals.run.', 'loops.run.')
WHERE source = 'goals';
UPDATE notifications
SET params = json_set(json_remove(params, '$.goalId'), '$.loopId', json_extract(params, '$.goalId'))
WHERE json_extract(params, '$.goalId') IS NOT NULL;
UPDATE notifications SET subject_kind = 'loop' WHERE subject_kind = 'goal';
"#;
