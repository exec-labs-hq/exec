use std::collections::HashMap;

use rusqlite::params;

use super::super::{db_error, Store};
use super::board::{row_to_goal, GOAL_COLUMNS, GOAL_COLUMN_COUNT};
use super::projections::{schedule_from_parts, GoalProjection, GoalScheduleDecision};
use super::runs::row_to_run;

const INDEX_LIMIT: i64 = 200;

impl Store {
    /// Read one fixed-query projection page for active Goals in an organization.
    pub fn goal_projections_for_organization(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<GoalProjection>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {GOAL_COLUMNS},repository.name,goal.schedule_json,goal.schedule_state,
                        goal.schedule_max_run_seconds,goal.next_due_at_ms,goal.schedule_cursor_ms
                 FROM goals AS goal JOIN repositories AS repository
                   ON repository.id=goal.repository_id AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 WHERE goal.user_id=?1 AND goal.organization_id=?2 AND goal.archived_at_ms IS NULL
                 ORDER BY goal.updated_at_ms DESC,goal.id DESC LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, organization_id, INDEX_LIMIT], |row| {
                let goal = row_to_goal(row, 0)?;
                let schedule = schedule_from_parts(
                    &goal,
                    row.get(GOAL_COLUMN_COUNT + 1)?,
                    row.get(GOAL_COLUMN_COUNT + 2)?,
                    row.get(GOAL_COLUMN_COUNT + 3)?,
                    row.get(GOAL_COLUMN_COUNT + 4)?,
                    row.get(GOAL_COLUMN_COUNT + 5)?,
                )?;
                Ok(GoalProjection {
                    goal,
                    repository_name: row.get(GOAL_COLUMN_COUNT)?,
                    schedule,
                    latest_run: None,
                    latest_schedule_decision: None,
                })
            })
            .map_err(db_error)?;
        let mut projections = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?;
        let indexes: HashMap<_, _> = projections
            .iter()
            .enumerate()
            .map(|(index, projection)| (projection.goal.id.clone(), index))
            .collect();
        let mut latest = connection
            .prepare(&format!(
                "WITH selected AS (
                   SELECT id FROM goals WHERE user_id=?1 AND organization_id=?2
                     AND archived_at_ms IS NULL ORDER BY updated_at_ms DESC,id DESC LIMIT ?3
                 ), ranked AS (
                   SELECT run.*,ROW_NUMBER() OVER (
                     PARTITION BY run.goal_id ORDER BY run.attempt_no DESC,run.id DESC
                   ) AS rank FROM runs AS run JOIN selected ON selected.id=run.goal_id
                   WHERE run.user_id=?1
                 ) SELECT {} FROM ranked AS run WHERE rank=1",
                super::board::RUN_COLUMNS
            ))
            .map_err(db_error)?;
        let runs = latest
            .query_map(params![user_id, organization_id, INDEX_LIMIT], |row| {
                row_to_run(row, 0).map(|run| run.expect("selected Run exists"))
            })
            .map_err(db_error)?;
        for run in runs {
            let run = run.map_err(db_error)?;
            if let Some(index) = indexes.get(&run.goal_id) {
                projections[*index].latest_run = Some(run);
            }
        }
        let mut decisions = connection
            .prepare(
                "WITH selected AS (
                   SELECT id FROM goals WHERE user_id=?1 AND organization_id=?2
                     AND archived_at_ms IS NULL ORDER BY updated_at_ms DESC,id DESC LIMIT ?3
                 ), ranked AS (
                   SELECT decision.*,ROW_NUMBER() OVER (
                     PARTITION BY decision.goal_id ORDER BY decision.decided_at_ms DESC,decision.id DESC
                   ) AS rank FROM goal_schedule_decisions AS decision
                   JOIN selected ON selected.id=decision.goal_id
                 ) SELECT goal_id,decided_at_ms,occurrence_ms,decision,reason_code
                   FROM ranked WHERE rank=1",
            )
            .map_err(db_error)?;
        let rows = decisions
            .query_map(params![user_id, organization_id, INDEX_LIMIT], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    GoalScheduleDecision {
                        decided_at_ms: row.get(1)?,
                        occurrence_ms: row.get(2)?,
                        decision: row.get(3)?,
                        reason_code: row.get(4)?,
                    },
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (goal_id, decision) = row.map_err(db_error)?;
            if let Some(index) = indexes.get(&goal_id) {
                projections[*index].latest_schedule_decision = Some(decision);
            }
        }
        Ok(projections)
    }
}
