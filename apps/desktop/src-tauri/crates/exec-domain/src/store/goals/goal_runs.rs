//! A Loop's Run history: creating a Run for a Goal and paging its attempts.

use rusqlite::params;

use super::super::runs::{row_to_run, RunCursor, RunListPage, RUN_COLUMNS};
use super::super::{db_error, Store};
use super::goal_rows::read_goal;
use super::GoalDetail;

const RUN_PAGE_LIMIT: i64 = 200;

impl Store {
    /// Read a bounded page of one Goal's Run history, newest attempt first.
    pub fn goal_runs_page(
        &self,
        user_id: &str,
        goal_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<RunListPage, String> {
        let cursor = cursor.map(RunCursor::decode).transpose()?;
        let limit = limit.clamp(1, RUN_PAGE_LIMIT);
        let connection = self.lock_connection()?;
        read_goal(&connection, user_id, goal_id)?
            .ok_or_else(|| "Goal is unavailable.".to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS}
                 FROM runs AS run
                 WHERE run.goal_id=?1 AND run.user_id=?2
                   AND (?3 IS NULL
                     OR run.attempt_no < ?3
                     OR (run.attempt_no = ?3 AND run.id < ?4))
                 ORDER BY run.attempt_no DESC,run.id DESC
                 LIMIT ?5"
            ))
            .map_err(db_error)?;
        let mut items = statement
            .query_map(
                params![
                    goal_id,
                    user_id,
                    cursor.as_ref().map(|cursor| cursor.attempt_no),
                    cursor.as_ref().map(|cursor| cursor.run_id.as_str()),
                    limit + 1,
                ],
                |row| row_to_run(row, 0).map(|record| record.expect("selected Run exists")),
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                RunCursor {
                    attempt_no: item.attempt_no,
                    run_id: item.id.clone(),
                }
                .encode()
            })
        } else {
            None
        };
        Ok(RunListPage { items, next_cursor })
    }

    /// Read one Goal with an initial bounded page of its durable Run history.
    pub fn goal_detail(
        &self,
        user_id: &str,
        goal_id: &str,
        run_cursor: Option<&str>,
        run_limit: i64,
    ) -> Result<Option<GoalDetail>, String> {
        let goal = self.goal(user_id, goal_id)?;
        let Some(goal) = goal else {
            return Ok(None);
        };
        let runs = self.goal_runs_page(user_id, goal_id, run_cursor, run_limit)?;
        Ok(Some(GoalDetail { goal, runs }))
    }
}
