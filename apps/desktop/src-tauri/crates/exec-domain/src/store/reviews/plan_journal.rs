use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use super::types::{ReviewScope, RunRecord};

impl Store {
    /// Persist the exact plan reviewer set before sending it to the service.
    /// The transaction gives recovery either every reviewer to replay or none,
    /// never a partial batch that could receive a different allotment.
    pub fn record_plan_review_admission_runs(&self, records: &[RunRecord]) -> Result<(), String> {
        let Some(first) = records.first() else {
            return Err("invalid plan review admission journal".to_string());
        };
        if records.len() > 3
            || records.iter().enumerate().any(|(order, record)| {
                record.scope != ReviewScope::Plan
                    || record.batch_id != first.batch_id
                    || record.user_id != first.user_id
                    || record.scope_id != first.scope_id
                    || record.reviewer_order != order as i64
                    || record.remote_admission_started
                    || record.domain_admitted
                    || record.settlement.is_none()
            })
        {
            return Err("invalid plan review admission journal".to_string());
        }
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        for record in records {
            transaction
                .execute(
                    "INSERT INTO review_run_operations( \
                       run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                       output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                       organization_id,plan_revision_id,harness_id,model_id, \
                       remote_admission_started,domain_admitted,stop_requested \
                     ) VALUES(?1,?2,?3,'plan',?4,?5,?6,?7,0,?8,?9,?10,?11,?12,0,0,0)",
                    params![
                        record.run_id,
                        record.batch_id,
                        record.user_id,
                        record.scope_id,
                        record.reviewer_order,
                        record.output_path_relative,
                        record.process_epoch,
                        now,
                        record.settlement.as_ref().map(|id| &id.organization_id),
                        record.settlement.as_ref().map(|id| &id.plan_revision_id),
                        record.settlement.as_ref().map(|id| &id.harness_id),
                        record.settlement.as_ref().map(|id| &id.model_id),
                    ],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
    }

    /// Mark that native is about to send the already-journaled plan request.
    /// The write commits before network I/O, so recovery can distinguish a
    /// process that died before sending from one with an uncertain response.
    pub fn begin_plan_remote_admission(
        &self,
        operation_id: &str,
        user_id: &str,
        batch_id: &str,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let phase: Option<String> = transaction
            .query_row(
                "SELECT phase FROM review_batch_operations \
                 WHERE operation_id=?1 AND user_id=?2 AND scope='plan' AND requested_batch_id=?3",
                params![operation_id, user_id, batch_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if !matches!(phase.as_deref(), Some("requested" | "preparing")) {
            return Ok(false);
        }
        let changed = transaction
            .execute(
                "UPDATE review_run_operations SET remote_admission_started=1 \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("missing plan review admission journal".to_string());
        }
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Confirm the service admission and answer the local operation together.
    /// A sign-out that won first leaves the operation answered but retains the
    /// now-confirmed run records so they are settled rather than orphaned.
    pub fn confirm_plan_review_admission(
        &self,
        operation_id: &str,
        user_id: &str,
        batch_id: &str,
        expected_runs: usize,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let confirmed = transaction
            .execute(
                "UPDATE review_run_operations SET domain_admitted=1 \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        if confirmed != expected_runs {
            return Err("plan review admission journal changed unexpectedly".to_string());
        }
        let admitted = transaction
            .execute(
                "UPDATE review_batch_operations SET phase='admitted', reason_code=NULL, completed_at=?3 \
                 WHERE operation_id=?1 AND user_id=?2 AND phase IN ('requested','preparing')",
                params![operation_id, user_id, now],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(admitted == 1)
    }

    /// Retain a Stop that arrived before the plans service had confirmed a run.
    pub fn request_stop_for_unconfirmed_plan_run(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE review_run_operations SET stop_requested=1 \
                 WHERE user_id=?1 AND run_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, run_id],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Drop an exact plan intent that is proven never to have reached its
    /// service boundary. The normal cleanup path is intentionally narrower:
    /// confirmed runs stay journaled until their terminal state is accepted.
    pub fn forget_unconfirmed_plan_review_runs(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM review_run_operations \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
