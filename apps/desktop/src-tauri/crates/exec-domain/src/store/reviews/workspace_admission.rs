use rusqlite::params;

use super::super::db_error;
use super::super::Store;
use super::types::WorkspaceReviewAdmission;
use super::workspace_support::prune_workspace_reviews;

fn insert_workspace_review(
    transaction: &rusqlite::Transaction<'_>,
    admission: &WorkspaceReviewAdmission,
    now: i64,
    process_epoch: Option<&str>,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO workspace_review_batches( \
               id,user_id,thread_id,repository_id,base_commit,head_commit, \
               tree_oid,changed_file_count,created_at \
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                admission.batch_id,
                admission.user_id,
                admission.thread_id,
                admission.repository_id,
                admission.base_commit,
                admission.head_commit,
                admission.tree_oid,
                admission.changed_file_count,
                now
            ],
        )
        .map_err(db_error)?;
    for (order, (run_id, harness_id, model_id, limit)) in admission.reviewers.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO workspace_review_runs( \
                   id,batch_id,harness_id,model_id,reviewer_order,comment_limit,state \
                 ) VALUES(?1,?2,?3,?4,?5,?6,'queued')",
                params![
                    run_id,
                    admission.batch_id,
                    harness_id,
                    model_id,
                    order as i64,
                    limit
                ],
            )
            .map_err(db_error)?;
        if let Some(process_epoch) = process_epoch {
            transaction
                .execute(
                    "INSERT INTO review_run_operations( \
                       run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                       output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                       remote_admission_started,domain_admitted,stop_requested \
                     ) VALUES(?1,?2,?3,'workspace',?4,?5,?6,?7,0,?8,1,1,0)",
                    params![
                        run_id,
                        admission.batch_id,
                        admission.user_id,
                        admission.thread_id,
                        order as i64,
                        super::super::WORKSPACE_REVIEW_RESULT_FILE,
                        process_epoch,
                        now,
                    ],
                )
                .map_err(db_error)?;
        }
    }
    prune_workspace_reviews(transaction, &admission.user_id, &admission.thread_id)
}

impl Store {
    /// Record one workspace batch and all of its queued reviewers atomically.
    ///
    /// Every reviewer gets a durable row before any harness session exists, so a
    /// run can never start without a row to settle it. Retention runs in the
    /// same transaction: a new review is exactly the moment an old one stops
    /// being worth keeping.
    #[cfg(test)]
    pub fn admit_workspace_review(
        &self,
        admission: &WorkspaceReviewAdmission,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        insert_workspace_review(&transaction, admission, now, None)?;
        transaction.commit().map_err(db_error)
    }

    /// Commit workspace-domain admission, every queued run, and every native
    /// recovery row in one transaction. A concurrent Stop or sign-out either
    /// wins before this transaction, creating no batch, or waits and then sees
    /// every run it must settle.
    pub fn admit_workspace_review_with_journal(
        &self,
        operation_id: &str,
        process_epoch: &str,
        admission: &WorkspaceReviewAdmission,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let admitted = transaction
            .execute(
                "UPDATE review_batch_operations \
                 SET phase='admitted',reason_code=NULL,completed_at=?2 \
                 WHERE operation_id=?1 AND phase IN ('requested','preparing')",
                params![operation_id, now],
            )
            .map_err(db_error)?;
        if admitted != 1 {
            return Ok(false);
        }
        insert_workspace_review(&transaction, admission, now, Some(process_epoch))?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
