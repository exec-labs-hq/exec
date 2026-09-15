use rusqlite::params;

use super::super::{db_error, Store};
use super::types::RunRecord;

impl Store {
    /// Record one run this process owns after its domain confirms it.
    ///
    /// Plan admission uses [`record_plan_review_admission_runs`] instead so an
    /// uncertain service response can be replayed exactly after a restart.
    #[cfg(test)]
    pub fn record_review_run(&self, record: &RunRecord) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "INSERT INTO review_run_operations( \
                   run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17) \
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
                    record.settlement.as_ref().map(|id| &id.organization_id),
                    record.settlement.as_ref().map(|id| &id.plan_revision_id),
                    record.settlement.as_ref().map(|id| &id.harness_id),
                    record.settlement.as_ref().map(|id| &id.model_id),
                    i64::from(record.remote_admission_started),
                    i64::from(record.domain_admitted),
                    i64::from(record.stop_requested),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
