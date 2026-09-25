use rusqlite::params;

use super::super::{db_error, Store};
use super::types::RunRecord;

impl Store {
    /// Record one run this process owns after its domain confirms it.
    ///
    #[cfg(test)]
    pub fn record_review_run(&self, record: &RunRecord) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "INSERT INTO review_run_operations( \
                   run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch,terminal_delivery_pending,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) \
                 ON CONFLICT(run_id) DO UPDATE SET \
                   process_epoch=excluded.process_epoch, \
                   output_path_relative=excluded.output_path_relative",
                params![
                    record.run_id,
                    record.batch_id,
                    record.user_id,
                    record.scope.as_str(),
                    record.scope_id,
                    record.reviewer_order,
                    record.output_path_relative,
                    record.process_epoch,
                    0,
                    now,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
