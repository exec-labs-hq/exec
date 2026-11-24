//! A Loop's Run history: creating a Run for a Loop and paging its attempts.

use rusqlite::params;

use super::super::runs::{row_to_run, RunCursor, RunListItem, RunListPage, RUN_COLUMNS};
use super::super::{db_error, Store};
use super::loop_rows::read_loop;
use super::resume::{is_waiting_on_person, RESUMED_BY};
use super::LoopDetail;
use crate::loops::failure::PauseCode;

const RUN_PAGE_LIMIT: i64 = 200;

impl Store {
    /// Read a bounded page of one Loop's Run history, newest attempt first.
    pub fn loop_runs_page(
        &self,
        user_id: &str,
        loop_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<RunListPage, String> {
        let cursor = cursor.map(RunCursor::decode).transpose()?;
        let limit = limit.clamp(1, RUN_PAGE_LIMIT);
        let connection = self.lock_connection()?;
        read_loop(&connection, user_id, loop_id)?
            .ok_or_else(|| "Loop is unavailable.".to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS},run.pause_code,
                        CASE WHEN run.phase='settled' AND run.pause_code IS NOT NULL
                             THEN {RESUMED_BY} END AS resumed_by
                 FROM runs AS run
                 WHERE run.loop_id=?1 AND run.user_id=?2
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
                    loop_id,
                    user_id,
                    cursor.as_ref().map(|cursor| cursor.attempt_no),
                    cursor.as_ref().map(|cursor| cursor.run_id.as_str()),
                    limit + 1,
                ],
                |row| {
                    let run = row_to_run(row, 0)?.expect("selected Run exists");
                    let pause_code: Option<String> = row.get("pause_code")?;
                    let resumed_by: Option<String> = row.get("resumed_by")?;
                    let has_pause = pause_code.as_deref().and_then(PauseCode::parse).is_some();
                    let waiting_on_person =
                        is_waiting_on_person(run.phase.as_str(), has_pause, resumed_by.as_deref());
                    Ok(RunListItem {
                        run,
                        waiting_on_person,
                    })
                },
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                RunCursor {
                    attempt_no: item.run.attempt_no,
                    run_id: item.run.id.clone(),
                }
                .encode()
            })
        } else {
            None
        };
        Ok(RunListPage { items, next_cursor })
    }

    /// Read one Loop with an initial bounded page of its durable Run history.
    pub fn loop_detail(
        &self,
        user_id: &str,
        loop_id: &str,
        run_cursor: Option<&str>,
        run_limit: i64,
    ) -> Result<Option<LoopDetail>, String> {
        let Some(loop_record) = self.loop_by_id(user_id, loop_id)? else {
            return Ok(None);
        };
        let runs = self.loop_runs_page(user_id, loop_id, run_cursor, run_limit)?;
        Ok(Some(LoopDetail { loop_record, runs }))
    }
}
