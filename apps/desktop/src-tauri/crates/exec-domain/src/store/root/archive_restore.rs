use super::super::*;
use crate::orchestration::wake::MAX_AUTONOMOUS_WAKES;

impl Store {
    /// Restore visibility only after the owned checkout has been recovered.
    /// Keep thread identity, title, branch, pinning, chats and tab metadata.
    pub fn restore_archived_thread(
        &self,
        user: &str,
        id: &str,
        commit: &str,
        path: &str,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction.execute(
            "UPDATE threads SET state='active',archive_commit=NULL,archived_at=NULL,updated_at=MAX(updated_at,?5) \
             WHERE id=?1 AND user_id=?2 AND kind='repository' AND state='archived' AND deleted_at IS NULL \
               AND archive_commit=?3 AND worktree_path=?4",
            params![id, user, commit, path, chrono::Utc::now().timestamp()],
        ).map_err(db_error)?;
        if changed != 1 {
            return Err("archive not found".into());
        }
        crate::store::loops::achieved_archive::complete_workspace_archive(
            &transaction,
            user,
            id,
            chrono::Utc::now().timestamp_millis(),
        )?;
        pause_restored_runs(&transaction, user, Some(id), None)?;
        transaction.commit().map_err(db_error)
    }

    /// A validated receipt can recover a path cleared by legacy startup cleanup.
    /// Record it before Git creation so startup cannot discard an interrupted restore.
    pub fn checkpoint_archived_worktree_path(
        &self,
        user: &str,
        id: &str,
        commit: &str,
        path: &str,
    ) -> Result<(), String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE threads SET worktree_path=?4 WHERE id=?1 AND user_id=?2 \
             AND kind='repository' AND state='archived' AND deleted_at IS NULL \
             AND archive_commit=?3 AND worktree_path=''",
                params![id, user, commit, path],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("archive changed during path recovery".into());
        }
        Ok(())
    }

    /// Restore a standalone Task, never a project conversation or shared scope.
    /// The existing vendor binding and transcript are resumed when opened.
    pub fn restore_archived_task(&self, user: &str, id: &str) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        if !crate::store::orchestration::personal_archive_ready(&transaction, user, id)? {
            return Err("Task work is still stopping.".into());
        }
        let changed = transaction
            .execute(
                &format!("UPDATE conversations AS conversation SET archived_at=NULL,entity_version=entity_version+1 \
             WHERE conversation.id=?1 AND conversation.user_id=?2 AND conversation.archived_at IS NOT NULL \
               AND conversation.deleted_at IS NULL AND {} \
               AND EXISTS(SELECT 1 FROM threads WHERE threads.id=conversation.thread_id \
                 AND threads.user_id=?2 AND threads.kind='task' AND threads.state='active' \
                 AND threads.deleted_at IS NULL)",crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL),
                params![id, user],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("task archive not found".into());
        }
        // Explicit restore permits fresh work on the same personal Run. It
        // never reopens child attempts or their gates, nor restores the queue.
        transaction.execute(
            "UPDATE runs SET children_closed_at_ms=NULL
             WHERE user_id=?1 AND parent_conversation_id=?2 AND phase<>'settled' AND trigger='chat'
               AND EXISTS(SELECT 1 FROM conversations WHERE id=?2 AND user_id=?1 AND purpose='personal')",
            params![user,id]).map_err(db_error)?;
        pause_restored_runs(&transaction, user, None, Some(id))?;
        transaction.commit().map_err(db_error)
    }
}

/// Restoring visibility must not silently launch a new coding turn. Existing
/// Run history stays intact; the person can explicitly continue paused work.
fn pause_restored_runs(
    transaction: &rusqlite::Transaction<'_>,
    user: &str,
    thread: Option<&str>,
    conversation: Option<&str>,
) -> Result<(), String> {
    transaction.execute(
        "INSERT INTO orchestration_parent_wakes \
         (run_id,last_wake_at_ms,window_started_at_ms,updated_at_ms,paused_at_ms,last_skip_reason,wakes_in_window) \
         SELECT id,?4,?4,?4,?4,'awaiting_human',?5 FROM runs \
         WHERE user_id=?1 AND phase<>'settled' \
           AND ((?2 IS NOT NULL AND thread_id=?2) OR (?3 IS NOT NULL AND parent_conversation_id=?3)) \
         ON CONFLICT(run_id) DO UPDATE SET \
           paused_at_ms=COALESCE(orchestration_parent_wakes.paused_at_ms,excluded.paused_at_ms), \
           wakes_in_window=MAX(orchestration_parent_wakes.wakes_in_window,excluded.wakes_in_window), \
           last_skip_reason='awaiting_human',updated_at_ms=excluded.updated_at_ms",
        params![user, thread, conversation, chrono::Utc::now().timestamp_millis(), MAX_AUTONOMOUS_WAKES],
    ).map_err(db_error)?;
    Ok(())
}
