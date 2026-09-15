use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use super::types::{WorkspaceReviewBatch, WorkspaceReviewComment};
use super::workspace_support::{derive_batch_state, run_from_workspace_row};

impl Store {
    /// Recent batches for one worktree, newest first, with derived state.
    pub fn workspace_review_batches(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<WorkspaceReviewBatch>, String> {
        let connection = self.lock_connection()?;
        let mut batch_statement = connection
            .prepare(
                "SELECT id,thread_id,repository_id,base_commit,head_commit,tree_oid, \
                   changed_file_count,created_at \
                 FROM workspace_review_batches WHERE user_id=?1 AND thread_id=?2 \
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(db_error)?;
        let mut run_statement = connection
            .prepare(
                "SELECT id,batch_id,harness_id,model_id,reviewer_order,comment_limit, \
                   state,reason_code,started_at,completed_at \
                 FROM workspace_review_runs WHERE batch_id=?1 ORDER BY reviewer_order",
            )
            .map_err(db_error)?;
        let rows = batch_statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut batches = Vec::with_capacity(rows.len());
        for (id, thread, repository, base, head, tree, changed, created) in rows {
            let runs = run_statement
                .query_map(params![id], run_from_workspace_row)
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            let (state, completed_at) = derive_batch_state(&runs);
            batches.push(WorkspaceReviewBatch {
                id,
                thread_id: thread,
                repository_id: repository,
                base_commit: base,
                head_commit: head,
                tree_oid: tree,
                changed_file_count: changed,
                created_at: created,
                state,
                completed_at,
                runs,
            });
        }
        Ok(batches)
    }

    /// Every comment in one batch, with the reviewer that wrote it.
    ///
    /// Ordered by severity first so the reader meets the most serious finding
    /// before the least, then by reviewer order and comment id so the list is
    /// stable across reloads.
    pub fn workspace_review_comments(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Vec<WorkspaceReviewComment>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT c.id,c.run_id,c.path,c.start_line,c.end_line,c.severity,c.title,c.body, \
                   r.harness_id,r.model_id \
                 FROM workspace_review_comments c \
                 JOIN workspace_review_runs r ON r.id = c.run_id \
                 JOIN workspace_review_batches b ON b.id = r.batch_id \
                 WHERE b.id=?1 AND b.user_id=?2 \
                 ORDER BY CASE c.severity WHEN 'high' THEN 0 WHEN 'med' THEN 1 ELSE 2 END, \
                   r.reviewer_order, c.id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![batch_id, user_id], |row| {
                Ok(WorkspaceReviewComment {
                    id: row.get(0)?,
                    run_id: row.get(1)?,
                    path: row.get(2)?,
                    start_line: row.get(3)?,
                    end_line: row.get(4)?,
                    severity: row.get(5)?,
                    title: row.get(6)?,
                    body: row.get(7)?,
                    harness_id: row.get(8)?,
                    model_id: row.get(9)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// One batch this account owns, with its runs and derived state.
    ///
    /// Reconciliation needs it: a run left by a dead process can only be
    /// validated against the tree, reviewer, and allotment its batch recorded.
    pub fn workspace_review_batch(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Option<WorkspaceReviewBatch>, String> {
        let connection = self.lock_connection()?;
        let batch = connection
            .query_row(
                "SELECT id,thread_id,repository_id,base_commit,head_commit,tree_oid, \
                   changed_file_count,created_at \
                 FROM workspace_review_batches WHERE id=?1 AND user_id=?2",
                params![batch_id, user_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, i64>(7)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((id, thread, repository, base, head, tree, changed, created)) = batch else {
            return Ok(None);
        };
        let mut statement = connection
            .prepare(
                "SELECT id,batch_id,harness_id,model_id,reviewer_order,comment_limit, \
                   state,reason_code,started_at,completed_at \
                 FROM workspace_review_runs WHERE batch_id=?1 ORDER BY reviewer_order",
            )
            .map_err(db_error)?;
        let runs = statement
            .query_map(params![id], run_from_workspace_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let (state, completed_at) = derive_batch_state(&runs);
        Ok(Some(WorkspaceReviewBatch {
            id,
            thread_id: thread,
            repository_id: repository,
            base_commit: base,
            head_commit: head,
            tree_oid: tree,
            changed_file_count: changed,
            created_at: created,
            state,
            completed_at,
            runs,
        }))
    }
}
