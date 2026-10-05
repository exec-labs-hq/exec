use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::records::row_to_run;
use super::records::RUN_COLUMNS;
use super::RunRecord;
use crate::runs::RunPhase;

fn read_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM runs AS run WHERE run.id=?1 AND run.user_id=?2"),
            params![run_id, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

fn mutable_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
    expected_version: i64,
) -> Result<RunRecord, String> {
    let run =
        read_run(transaction, user_id, run_id)?.ok_or_else(|| "Run is unavailable.".to_string())?;
    if run.version != expected_version {
        return Err("This Run changed since you loaded it. Reload and try again.".to_string());
    }
    Ok(run)
}

impl Store {
    /// Stop a non-preparing Run and prevent a queued job from starting later.
    pub fn stop_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<RunRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = mutable_run(&transaction, user_id, run_id, expected_version)?;
        match current.phase {
            RunPhase::Preparing => return Err("This Run is still preparing.".to_string()),
            RunPhase::Settled => {
                transaction.commit().map_err(db_error)?;
                return Ok(current);
            }
            _ => {}
        }
        transaction
            .execute(
                "UPDATE run_jobs SET state='cancelled',claimed_by=NULL,lease_until_ms=NULL,updated_at_ms=?2
                 WHERE run_id=?1 AND state='queued'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=?3,
                     version=version+1,updated_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND phase<>'settled'",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(run)
    }
}
