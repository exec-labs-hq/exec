use rusqlite::params;

use super::super::{db_error, Store};
use super::types::WorkspaceReviewCommentInput;
use super::workspace_support::{prune_workspace_reviews, stored_comment_id};

impl Store {
    /// Move one admitted run to running. A compare-and-set, so a run that Stop
    /// settled while its session was being admitted stays settled.
    pub fn start_workspace_review_run(&self, run_id: &str) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE workspace_review_runs SET state='running', started_at=?2 \
                 WHERE id=?1 AND state='queued'",
                params![run_id, now],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Settle one run exactly once, with whatever it produced.
    ///
    /// The `state IN ('queued','running')` guard is the exactly-once rule:
    /// whichever of success, Stop, and the deadline commits first is the answer,
    /// and a later arrival closes its resources without rewriting it. Returns
    /// whether this call was the one that settled the run.
    pub fn settle_workspace_review_run(
        &self,
        run_id: &str,
        state: &str,
        reason_code: Option<&str>,
        comments: &[WorkspaceReviewCommentInput],
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE workspace_review_runs SET state=?2, reason_code=?3, completed_at=?4 \
                 WHERE id=?1 AND state IN ('queued','running')",
                params![run_id, state, reason_code, now],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Ok(false);
        }
        // The allotment is enforced here as well as by the validator, because
        // this is the last boundary before storage and it is the one that knows
        // what the run was actually promised.
        let limit: i64 = transaction
            .query_row(
                "SELECT comment_limit FROM workspace_review_runs WHERE id=?1",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if comments.len() as i64 > limit {
            return Err("review run exceeded its comment allotment".into());
        }
        for comment in comments {
            transaction
                .execute(
                    "INSERT INTO workspace_review_comments( \
                       id,run_id,path,start_line,end_line,severity,title,body,created_at \
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![
                        stored_comment_id(run_id, &comment.id),
                        run_id,
                        comment.path,
                        comment.start_line,
                        comment.end_line,
                        comment.severity,
                        comment.title,
                        comment.body,
                        now
                    ],
                )
                .map_err(db_error)?;
        }
        // History changes the moment a batch finishes, not the next time one
        // starts, so the bound is applied here too. Without this a worktree sits
        // one batch over the limit for however long it is between reviews.
        let owner: (String, String) = transaction
            .query_row(
                "SELECT b.user_id, b.thread_id \
                 FROM workspace_review_batches b \
                 JOIN workspace_review_runs r ON r.batch_id = b.id \
                 WHERE r.id=?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        prune_workspace_reviews(&transaction, &owner.0, &owner.1)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
