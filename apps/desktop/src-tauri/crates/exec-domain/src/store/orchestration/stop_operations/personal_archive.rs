//! Personal chat archival owns the existing Run-wide stop and admission gate.
use rusqlite::{params, Connection, TransactionBehavior};

use super::agent_stop::stop_subtree;
use crate::store::orchestration::identity::agent_for_conversation;
use crate::store::{child_gate, db_error, Store};

impl Store {
    /// Persist cancellation before any process teardown. Repeating an archive
    /// resumes its existing stop; legacy Tasks keep their single-chat lifecycle.
    pub fn prepare_personal_task_archive(
        &self,
        user_id: &str,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut db = self.lock_connection()?;
        let transaction = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let personal: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations AS chat
             JOIN threads AS thread ON thread.id=chat.thread_id AND thread.user_id=chat.user_id
             WHERE chat.id=?1 AND chat.user_id=?2 AND chat.purpose='personal'
               AND chat.deleted_at IS NULL AND chat.archived_at IS NULL
               AND thread.kind='task' AND thread.repository_id IS NULL
               AND thread.state='active' AND thread.deleted_at IS NULL)",
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if personal {
            if let Some(root) = agent_for_conversation(&transaction, conversation_id)? {
                child_gate::force_close(&transaction, &root.run_id, now_ms)?;
                stop_subtree(&transaction, &root, now_ms).map_err(|error| error.code)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(personal)
    }

    /// Runtime teardown and every accepted stop must be confirmed before the
    /// conversation disappears. The ledger marker checks this again atomically.
    pub fn personal_task_archive_ready(
        &self,
        user: &str,
        conversation: &str,
    ) -> Result<bool, String> {
        let db = self.lock_connection()?;
        personal_archive_ready(&db, user, conversation)
    }
}

pub(crate) fn personal_archive_ready(
    db: &Connection,
    user: &str,
    conversation: &str,
) -> Result<bool, String> {
    db.query_row("SELECT NOT EXISTS(
        SELECT 1 FROM conversations AS chat JOIN runs AS run
          ON run.parent_conversation_id=chat.id AND run.user_id=chat.user_id
        WHERE chat.id=?1 AND chat.user_id=?2 AND chat.purpose='personal' AND (
          (run.phase<>'settled' AND run.children_closed_at_ms IS NULL)
          OR EXISTS(SELECT 1 FROM orchestration_queued_requests WHERE parent_run_id=run.id)
          OR EXISTS(SELECT 1 FROM orchestration_workers AS worker
            JOIN orchestration_worker_attempts AS attempt ON attempt.worker_id=worker.id
            WHERE worker.run_id=run.id AND attempt.state IN ('admitting','running'))
          OR EXISTS(SELECT 1 FROM orchestration_stop_operations WHERE run_id=run.id AND state='pending')
          OR EXISTS(SELECT 1 FROM worktree_write_leases WHERE run_id=run.id)))",
        params![conversation,user],|row|row.get(0)).map_err(db_error)
}
