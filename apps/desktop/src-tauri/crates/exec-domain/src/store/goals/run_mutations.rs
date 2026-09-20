use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::RUN_COLUMNS;
use super::runs::row_to_run;
use super::{enqueue_run_projection_in_transaction, RunRecord};
use crate::goal::RunPhase;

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
    pub fn stop_goal_run(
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
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(run)
    }

    /// Requeue a Run only after it has explicitly asked a person to resolve it.
    pub fn retry_goal_run(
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
        if current.phase != RunPhase::NeedsHuman || current.outcome.is_some() {
            return Err("Only a Run that needs attention can be retried.".to_string());
        }
        transaction
            .execute(
                "UPDATE runs SET phase='planning',version=version+1,updated_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND phase='needs_human'",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO run_jobs(run_id,state,attempt,fence,not_before_ms,created_at_ms,updated_at_ms)
                 VALUES(?1,'queued',0,0,?2,?2,?2)
                 ON CONFLICT(run_id) DO UPDATE SET state='queued',attempt=0,
                   claimed_by=NULL,lease_until_ms=NULL,not_before_ms=?2,last_reason_code=NULL,
                   updated_at_ms=?2",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(run)
    }
}
