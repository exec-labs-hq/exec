//! Cleanup-only ownership proof, including bindings hidden by project deletion.
use crate::store::{db_error, Store};
use rusqlite::params;

const OWNED_PENDING: &str = "EXISTS(SELECT 1 FROM agent_start_requests request
 JOIN conversations conversation ON conversation.id=request.conversation_id
   AND conversation.user_id=request.user_id AND conversation.thread_id=request.thread_id
 JOIN threads thread ON thread.id=conversation.thread_id AND thread.user_id=request.user_id
 WHERE request.user_id=?1 AND request.conversation_id=?2
   AND request.stop_requested_at_ms IS NOT NULL AND request.closed_at_ms IS NULL)
 OR EXISTS(SELECT 1 FROM orchestration_stop_operations operation
 JOIN orchestration_stop_operation_targets target ON target.operation_id=operation.operation_id
 JOIN orchestration_worker_attempts attempt ON attempt.worker_id=target.worker_id
   AND attempt.generation=target.generation
 JOIN runs run ON run.id=operation.run_id AND run.user_id=?1
 JOIN conversations conversation ON conversation.id=attempt.child_conversation_id
   AND conversation.user_id=run.user_id AND conversation.thread_id=run.thread_id
 JOIN threads thread ON thread.id=conversation.thread_id AND thread.user_id=run.user_id
 WHERE operation.state='pending' AND conversation.id=?2)";
impl Store {
    /// Tombstones authorize no normal session operation, only an already-recorded stop.
    pub fn pending_owned_conversation_stop(
        &self,
        user: &str,
        conversation: &str,
    ) -> Result<bool, String> {
        self.lock_connection()?
            .query_row(
                &format!("SELECT {OWNED_PENDING}"),
                params![user, conversation],
                |row| row.get(0),
            )
            .map_err(db_error)
    }
    /// Preserve tombstones and history while retiring the owned native binding.
    pub fn complete_owned_conversation_stop(
        &self,
        user: &str,
        conversation: &str,
        now: i64,
    ) -> Result<(), String> {
        let changed=self.lock_connection()?.execute(&format!(
            "UPDATE conversations SET state='closed',updated_at=?3 WHERE user_id=?1 AND id=?2 AND ({OWNED_PENDING})"),
            params![user,conversation,now]).map_err(db_error)?;
        if changed != 1 {
            return Err("The stopped conversation is unavailable.".into());
        }
        Ok(())
    }
}
