use rusqlite::{params, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::loop_rows::read_loop;
use super::LoopRecord;

fn mutable_loop(
    transaction: &Transaction<'_>,
    user_id: &str,
    loop_id: &str,
    expected_version: i64,
) -> Result<LoopRecord, String> {
    let goal = read_loop(transaction, user_id, loop_id)?
        .ok_or_else(|| "Loop is unavailable.".to_string())?;
    if goal.archived_at_ms.is_some() {
        return Err("Loop is unavailable.".to_string());
    }
    if goal.version != expected_version {
        return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
    }
    Ok(goal)
}

fn updated_loop(
    transaction: &Transaction<'_>,
    user_id: &str,
    loop_id: &str,
) -> Result<LoopRecord, String> {
    read_loop(transaction, user_id, loop_id)?.ok_or_else(|| "Loop was not persisted.".to_string())
}

impl Store {
    /// Archive a Loop without deleting its durable Run history.
    pub fn archive_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<LoopRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        mutable_loop(&transaction, user_id, loop_id, expected_version)?;
        let changed = transaction
            .execute(
                "UPDATE loops
                 SET archived_at_ms=?3,updated_at_ms=?3,version=version+1
                 WHERE id=?1 AND user_id=?2 AND version=?4 AND archived_at_ms IS NULL",
                params![loop_id, user_id, now_ms, expected_version],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        let goal = updated_loop(&transaction, user_id, loop_id)?;
        transaction.commit().map_err(db_error)?;
        Ok(goal)
    }
}

/// Archive every live Loop a repository owns, in the transaction that hides
/// the repository, so no Loop outlives its repository.
pub(crate) fn archive_repository_loops_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    super::project_delete::cancel_project_work(transaction, user_id, repository_id, now_ms)?;
    transaction
        .execute(
            "UPDATE loops
             SET archived_at_ms=?1,next_due_at_ms=NULL,updated_at_ms=?1,version=version+1
             WHERE user_id=?2 AND repository_id=?3 AND archived_at_ms IS NULL",
            params![now_ms, user_id, repository_id],
        )
        .map_err(db_error)?;
    Ok(())
}
