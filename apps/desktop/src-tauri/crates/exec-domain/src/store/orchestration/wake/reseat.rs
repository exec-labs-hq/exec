//! Durable scope checks and atomic parent replacement for a live Run.
//!
//! Re-seating changes only the Run's parent pointer and its versioned summary.
//! Workers, mailbox entries, generations, and write leases remain bound to the
//! Run and are deliberately outside this module's write set.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};
use crate::exec::runs::RecordBase;
use crate::goal::title_from_objective;
use crate::store::runs::RunRecord;

/// The durable context required to create a replacement parent conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReseatProfile {
    pub run_id: String,
    pub goal_id: Option<String>,
    pub user_id: String,
    pub thread_id: String,
    pub repository_id: String,
    pub worktree_path: String,
    /// The owning Loop's slug, or `None` for a standalone Run.
    pub loop_slug: Option<String>,
    pub title: String,
    pub parent_conversation_id: String,
    pub parent_harness_id: Option<String>,
    pub parent_model_id: Option<String>,
    pub parent_state: Option<String>,
}

const RESEAT_PROFILE_QUERY: &str = "
SELECT run.id,run.goal_id,run.user_id,run.thread_id,run.repository_id,
       thread.worktree_path,goal.slug,goal.title,run.parent_conversation_id,
       parent.harness_id,parent.selected_model_id,parent.state,run.brief_snapshot
FROM runs AS run
LEFT JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
JOIN repositories AS repository ON repository.id=run.repository_id
  AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
JOIN threads AS thread ON thread.id=run.thread_id
  AND thread.user_id=run.user_id AND thread.repository_id=run.repository_id
  AND thread.kind='repository' AND thread.state='active' AND thread.deleted_at IS NULL
LEFT JOIN conversations AS parent ON parent.id=run.parent_conversation_id
WHERE run.id=?1 AND run.user_id=?2 AND run.parent_conversation_id=?3
  AND run.phase<>'settled'
  AND (run.goal_id IS NULL OR (goal.id IS NOT NULL AND goal.archived_at_ms IS NULL))
  AND (parent.id IS NULL OR parent.deleted_at IS NOT NULL OR parent.state='closed')";

impl ReseatProfile {
    /// Where this Run's durable record lives on disk.
    pub fn record_base(&self) -> RecordBase<'_> {
        match &self.loop_slug {
            Some(slug) => RecordBase::Loop(slug),
            None => RecordBase::Standalone,
        }
    }
}

impl Store {
    /// Read the owned durable scope for a parent that cannot receive another turn.
    ///
    /// Null-parent Runs are excluded deliberately. A schedule or manual Run that
    /// has never been attached to a conversation is not a re-seat candidate.
    pub fn reseat_profile(
        &self,
        user_id: &str,
        run_id: &str,
        expected_parent_id: &str,
    ) -> Result<Option<ReseatProfile>, String> {
        self.lock_connection()?
            .query_row(
                RESEAT_PROFILE_QUERY,
                params![run_id, user_id, expected_parent_id],
                |row| {
                    Ok(ReseatProfile {
                        run_id: row.get(0)?,
                        goal_id: row.get(1)?,
                        user_id: row.get(2)?,
                        thread_id: row.get(3)?,
                        repository_id: row.get(4)?,
                        worktree_path: row.get(5)?,
                        loop_slug: row.get(6)?,
                        title: match row.get::<_, Option<String>>(7)? {
                            Some(title) => title,
                            None => {
                                let objective: String = row.get(12)?;
                                title_from_objective(&objective)
                                    .unwrap_or_else(|| "Run".to_string())
                            }
                        },
                        parent_conversation_id: row.get(8)?,
                        parent_harness_id: row.get(9)?,
                        parent_model_id: row.get(10)?,
                        parent_state: row.get(11)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Compare-and-set a live Run onto a replacement parent conversation.
    ///
    /// The caller creates the conversation first. This method then verifies the
    /// original parent is still unavailable and the replacement belongs to the
    /// same owned repository thread, before changing the one durable pointer.
    pub fn reseat_run_parent(
        &self,
        user_id: &str,
        run_id: &str,
        expected_parent_id: &str,
        replacement_parent_id: &str,
        now_ms: i64,
    ) -> Result<Option<RunRecord>, String> {
        if user_id.is_empty()
            || run_id.is_empty()
            || expected_parent_id.is_empty()
            || replacement_parent_id.is_empty()
        {
            return Err("Re-seat input is not valid.".to_string());
        }

        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE runs AS run
                 SET parent_conversation_id=?4,reseat_count=reseat_count+1,
                     version=version+1,updated_at_ms=?5
                 WHERE run.id=?1 AND run.user_id=?2 AND run.parent_conversation_id=?3
                   AND run.phase<>'settled'
                   AND EXISTS(
                     SELECT 1 FROM repositories AS repository
                     JOIN threads AS thread ON thread.id=run.thread_id
                       AND thread.user_id=run.user_id AND thread.repository_id=run.repository_id
                       AND thread.kind='repository' AND thread.state='active'
                       AND thread.deleted_at IS NULL
                     WHERE repository.id=run.repository_id
                       AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
                   )
                   AND (run.goal_id IS NULL OR EXISTS(
                     SELECT 1 FROM goals AS goal
                     WHERE goal.id=run.goal_id AND goal.user_id=run.user_id
                       AND goal.archived_at_ms IS NULL
                   ))
                   AND EXISTS(
                     SELECT 1 FROM conversations AS replacement
                     WHERE replacement.id=?4 AND replacement.user_id=run.user_id
                       AND replacement.thread_id=run.thread_id
                       AND replacement.deleted_at IS NULL AND replacement.state<>'closed'
                   )
                   AND NOT EXISTS(
                     SELECT 1 FROM conversations AS parent
                     WHERE parent.id=run.parent_conversation_id
                       AND parent.deleted_at IS NULL AND parent.state<>'closed'
                   )",
                params![
                    run_id,
                    user_id,
                    expected_parent_id,
                    replacement_parent_id,
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);

        self.run(user_id, run_id)?
            .map(Some)
            .ok_or_else(|| "Run became unavailable after re-seat.".to_string())
    }
}
