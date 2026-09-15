use rusqlite::params;

use super::super::{db_error, Store};
use super::rows::run_from_row;
use super::types::RunRecord;

impl Store {
    pub fn set_review_run_delivery_pending(
        &self,
        run_id: &str,
        pending: bool,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE review_run_operations SET terminal_delivery_pending=?2 WHERE run_id=?1",
                params![run_id, i64::from(pending)],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Forget a run. Called only after durable terminal settlement and raw
    /// artifact cleanup have both succeeded, so a surviving row always means
    /// there is still something to finish or erase.
    pub fn forget_review_run(&self, run_id: &str) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM review_run_operations WHERE run_id=?1",
                params![run_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Every run this account has journaled, in a deterministic order.
    ///
    /// Stop reads this rather than the in-memory registry: a run that no task is
    /// driving - queued behind session admission, or left by a process that died
    /// - is exactly the run a signal alone cannot settle.
    pub fn journaled_runs_for_user(&self, user_id: &str) -> Result<Vec<RunRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 FROM review_run_operations WHERE user_id=?1 \
                 ORDER BY created_at, run_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], run_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Runs journaled by an earlier process epoch, which by definition have no
    /// live session behind them.
    pub fn stale_review_runs(
        &self,
        user_id: &str,
        current_epoch: &str,
    ) -> Result<Vec<RunRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 FROM review_run_operations \
                 WHERE user_id=?1 AND process_epoch<>?2 \
                 ORDER BY created_at, run_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, current_epoch], run_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }
}
