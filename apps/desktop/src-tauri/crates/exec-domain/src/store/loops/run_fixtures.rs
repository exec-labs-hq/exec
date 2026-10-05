//! Test-only Run creation for a Loop, the fixture every Run-history test builds on.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::runs::{NewRun, RunRecord};
use super::super::{db_error, Store};
use crate::runs::RunPhase;

impl Store {
    /// Add one Run to a Loop using organization and repository ids from that Loop.
    pub fn create_run(&self, request: &NewRun<'_>) -> Result<RunRecord, String> {
        if request.id.is_empty()
            || request.loop_id.is_empty()
            || request.user_id.is_empty()
            || request.thread_id.is_empty()
            || request.brief_snapshot.is_empty()
            || !(60..=2_592_000).contains(&request.max_run_seconds)
            || request.phase == RunPhase::Settled
        {
            return Err("Run input is not valid.".to_string());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let scope: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT lp.organization_id,lp.repository_id,lp.version
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 JOIN threads AS thread
                   ON thread.id=?3
                  AND thread.user_id=lp.user_id
                  AND thread.repository_id=lp.repository_id
                  AND thread.deleted_at IS NULL
                  AND thread.state='active'
                 WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL",
                params![request.loop_id, request.user_id, request.thread_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((organization_id, repository_id, loop_version)) = scope else {
            return Err("Loop is unavailable.".to_string());
        };
        let attempt_no: i64 = transaction
            .query_row(
                "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE loop_id=?1",
                [request.loop_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO runs(
                   id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                   parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                   report_timestamp_ms,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15)",
                params![
                    request.id,
                    request.loop_id,
                    loop_version,
                    request.user_id,
                    organization_id,
                    repository_id,
                    attempt_no,
                    request.trigger.as_str(),
                    request.thread_id,
                    request.parent_conversation_id,
                    request.phase.as_str(),
                    request.brief_snapshot,
                    request.max_run_seconds,
                    request.report_timestamp_ms,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.run(request.user_id, request.id)?
            .ok_or_else(|| "Run was not persisted.".to_string())
    }
}
