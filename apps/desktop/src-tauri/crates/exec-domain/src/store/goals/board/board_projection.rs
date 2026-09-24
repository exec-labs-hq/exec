use rusqlite::Row;

use super::super::types::{GoalBoardRepository, GoalCard, GoalScheduleCard, LocalWorkerAggregate};
use super::{invalid_value, row_to_goal, GOAL_COLUMN_COUNT, RUN_COLUMN_COUNT};
use crate::goal::schedule::{Schedule, ALL_WEEKDAYS};
use crate::goal::{lane, RunState};

pub(super) const BOARD_COLUMNS: &str = "
  repository.name,COALESCE(thread.branch,repository.base_branch),goal.schedule_json,
  CASE WHEN run.id IS NULL THEN NULL ELSE COALESCE(worker_counts.working,0) END,
  CASE WHEN run.id IS NULL THEN NULL ELSE COALESCE(queue_counts.queued,0) END,
  COALESCE(
    (SELECT attempt.harness_id
     FROM orchestration_workers AS ow
     JOIN orchestration_worker_attempts AS attempt
       ON attempt.worker_id = ow.id
      AND attempt.generation = ow.current_generation
     WHERE ow.run_id = run.id
     ORDER BY ow.created_at_ms DESC LIMIT 1),
    (SELECT tr.harness_id
     FROM terminal_runs AS tr
     WHERE tr.run_id = run.id
     LIMIT 1),
    (SELECT conv.harness_id
     FROM conversations AS conv
     WHERE conv.id = COALESCE(run.parent_conversation_id, thread.last_active_conversation_id)),
    (SELECT conv2.harness_id
     FROM conversations AS conv2
     WHERE conv2.thread_id = thread.id
     ORDER BY conv2.updated_at DESC LIMIT 1)
  )";

const BOARD_OFFSET: usize = GOAL_COLUMN_COUNT + RUN_COLUMN_COUNT;

fn schedule_card(
    value: Option<String>,
    index: usize,
) -> rusqlite::Result<Option<GoalScheduleCard>> {
    value
        .map(|value| {
            let schedule = Schedule::from_json(&value)
                .map_err(|error| invalid_value(index, error.to_string()))?;
            Ok(GoalScheduleCard {
                cadence_label: if schedule.weekdays == ALL_WEEKDAYS {
                    "daily".to_string()
                } else {
                    "weekly".to_string()
                },
            })
        })
        .transpose()
}

pub(super) fn goal_card_from_row(row: &Row<'_>) -> rusqlite::Result<GoalCard> {
    let goal = row_to_goal(row, 0)?;
    let latest_run = super::super::runs::row_to_run(row, GOAL_COLUMN_COUNT)?;
    let state = latest_run.as_ref().map(|run| RunState {
        phase: run.phase,
        outcome: run.outcome,
    });
    let local_workers: Option<rusqlite::Result<LocalWorkerAggregate>> =
        latest_run.as_ref().map(|_| {
            Ok(LocalWorkerAggregate {
                working: row.get(BOARD_OFFSET + 3)?,
                queued: row.get(BOARD_OFFSET + 4)?,
            })
        });

    Ok(GoalCard {
        goal,
        latest_run,
        lane: lane(state.as_ref()),
        repository: GoalBoardRepository {
            name: row.get(BOARD_OFFSET)?,
            branch: row.get(BOARD_OFFSET + 1)?,
        },
        schedule: schedule_card(row.get(BOARD_OFFSET + 2)?, BOARD_OFFSET + 2)?,
        local_workers: local_workers.transpose()?,
        harness_id: row.get(BOARD_OFFSET + 5)?,
    })
}
