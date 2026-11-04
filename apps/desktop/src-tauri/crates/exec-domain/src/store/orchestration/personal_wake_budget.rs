//! Personal wake budget writes at the existing parked-delivery boundary.
use crate::orchestration::wake::PERSONAL_MAX_AUTONOMOUS_WAKES;
use crate::store::{db_error, Store};
use rusqlite::params;

impl Store {
    /// Recheck the budget in the write itself. A human reset before this write
    /// keeps its zero budget and open gate; a later reset clears this pause.
    pub fn pause_personal_wakes_if_exhausted(
        &self,
        run_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed=self.lock_connection()?.execute(
            "UPDATE orchestration_parent_wakes
             SET paused_at_ms=?2,last_skip_reason='awaiting_human',updated_at_ms=?2
             WHERE run_id=?1 AND paused_at_ms IS NULL AND wakes_in_window>=?3
               AND EXISTS(SELECT 1 FROM runs AS run
                 JOIN conversations AS parent ON parent.id=run.parent_conversation_id
                   AND parent.user_id=run.user_id AND parent.thread_id=run.thread_id
                 JOIN threads AS thread ON thread.id=parent.thread_id AND thread.user_id=parent.user_id
                 WHERE run.id=orchestration_parent_wakes.run_id AND run.trigger='chat'
                   AND run.repository_id IS NULL AND run.loop_id IS NULL AND run.phase<>'settled'
                   AND parent.purpose='personal' AND parent.deleted_at IS NULL AND parent.archived_at IS NULL
                   AND thread.kind='task' AND thread.repository_id IS NULL AND thread.loop_id IS NULL
                   AND thread.state='active' AND thread.deleted_at IS NULL)",
            params![run_id,now_ms,PERSONAL_MAX_AUTONOMOUS_WAKES],
        ).map_err(db_error)?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
#[path = "personal_wake_budget_tests.rs"]
mod tests;
