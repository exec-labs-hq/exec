use rusqlite::params;

use super::super::db_error;
use super::types::{WorkspaceReviewRun, RETAINED_BATCHES_PER_WORKTREE};

/// Derive a batch's state from its own runs.
///
/// A batch is running until every reviewer is terminal, and completed after
/// that. Neither value is a verdict: whether the reviewers agreed, or whether
/// one of them failed, is answered by the run rows themselves.
pub fn derive_batch_state(runs: &[WorkspaceReviewRun]) -> (&'static str, Option<i64>) {
    let mut latest = None;
    for run in runs {
        if !matches!(run.state.as_str(), "succeeded" | "failed" | "stopped") {
            return ("running", None);
        }
        latest = latest.max(run.completed_at);
    }
    ("completed", latest)
}
/// The stored identity of one comment.
///
/// A reviewer chooses its own comment ids, and two reviewers in the same batch
/// can independently pick `c1`. Scoping the stored id by its run is what keeps
/// two valid results from colliding on a primary key and turning one reviewer's
/// success into an unexplained failure. The separator cannot appear in either
/// half: both are validated as identifiers before they reach storage.
pub fn stored_comment_id(run_id: &str, comment_id: &str) -> String {
    format!("{run_id}:{comment_id}")
}

/// Keep the newest completed batches for one worktree and drop the rest.
///
/// A batch with any non-terminal run is never pruned, however old it looks. Its
/// reviewer is running right now, and deleting the row it is about to settle
/// would turn a working review into an unexplained disappearance.
///
/// Only rows are removed. A batch's on-disk export is erased when its last run
/// settles, long before it becomes old enough to prune, and anything an
/// interrupted process left behind is removed by the coordinator's process-epoch
/// sweep. Retention is therefore never the owner of a directory.
pub fn prune_workspace_reviews(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    thread_id: &str,
) -> Result<(), String> {
    transaction
        .execute(
            "DELETE FROM workspace_review_batches WHERE id IN ( \
               SELECT b.id FROM workspace_review_batches b \
               WHERE b.user_id=?1 AND b.thread_id=?2 \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM workspace_review_runs r \
                   WHERE r.batch_id = b.id AND r.state IN ('queued','running') \
                 ) \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM workspace_review_cleanup_operations c \
                   WHERE c.batch_id = b.id \
                 ) \
               ORDER BY b.created_at DESC, b.id DESC \
               LIMIT -1 OFFSET ?3 \
             )",
            params![user_id, thread_id, RETAINED_BATCHES_PER_WORKTREE as i64],
        )
        .map_err(db_error)?;
    Ok(())
}

pub fn run_from_workspace_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceReviewRun> {
    Ok(WorkspaceReviewRun {
        id: row.get(0)?,
        batch_id: row.get(1)?,
        harness_id: row.get(2)?,
        model_id: row.get(3)?,
        reviewer_order: row.get(4)?,
        comment_limit: row.get(5)?,
        state: row.get(6)?,
        reason_code: row.get(7)?,
        started_at: row.get(8)?,
        completed_at: row.get(9)?,
    })
}
