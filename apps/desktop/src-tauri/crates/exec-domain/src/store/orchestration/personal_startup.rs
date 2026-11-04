//! Compensation for one failed initial personal startup, preserving its Run.
use crate::store::{db_error, Store};
use rusqlite::{params, OptionalExtension, TransactionBehavior};

impl Store {
    /// The caller holds attachment/thread admission and has confirmed native
    /// absence. A previously ready chat or any admitted work is never reopened.
    pub fn retry_unstarted_personal_control_run(
        &self,
        user: &str,
        thread: &str,
        conversation: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let run:Option<String>=tx.query_row(
            "SELECT run.id FROM runs AS run
             JOIN conversations AS chat ON chat.id=run.parent_conversation_id
             JOIN threads AS thread ON thread.id=chat.thread_id AND thread.user_id=chat.user_id
             JOIN orchestration_workers AS root ON root.run_id=run.id
               AND root.parent_worker_id IS NULL AND root.role='orchestrator'
             JOIN orchestration_worker_attempts AS attempt ON attempt.worker_id=root.id
               AND attempt.generation=root.current_generation
             WHERE run.user_id=?1 AND run.thread_id=?2 AND chat.id=?3 AND chat.user_id=?1
               AND chat.thread_id=?2 AND chat.purpose='personal' AND chat.state='failed'
               AND chat.creation_request_hash IS NOT NULL
               AND chat.native_session_id IS NULL AND chat.adapter_version IS NULL
               AND chat.deleted_at IS NULL AND chat.archived_at IS NULL
               AND thread.kind='task' AND thread.state='active' AND thread.deleted_at IS NULL
               AND run.phase='settled' AND run.outcome='stopped' AND run.children_closed_at_ms IS NULL
               AND attempt.state='failed' AND attempt.failure_code='planning_setup_failed'
               AND NOT EXISTS(SELECT 1 FROM orchestration_workers child
                   WHERE child.run_id=run.id AND child.id<>root.id)
               AND NOT EXISTS(SELECT 1 FROM run_jobs WHERE run_id=run.id)
               AND NOT EXISTS(SELECT 1 FROM orchestration_queued_requests WHERE parent_run_id=run.id)
               AND NOT EXISTS(SELECT 1 FROM runs prior
                   WHERE prior.parent_conversation_id=chat.id AND prior.id<>run.id)",
            params![user,thread,conversation],|r|r.get(0),
        ).optional().map_err(db_error)?;
        let Some(run) = run else {
            return Ok(false);
        };
        tx.execute(
            "UPDATE runs SET phase='running',outcome=NULL,ended_at_ms=NULL,
            version=version+1,updated_at_ms=?2 WHERE id=?1",
            params![run, now_ms],
        )
        .map_err(db_error)?;
        // Restore the root attempt in the same commit, so a tick cannot see a
        // running Run whose only coordinator is still terminal.
        super::control_root::ensure_run_root_in(&tx, thread, conversation, &run, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
}
