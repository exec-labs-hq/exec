//! Personal guidance is selected only from native chat ownership and purpose.

use super::OrchestrationService;

impl OrchestrationService {
    pub fn is_personal_root(&self, user_id: &str, conversation_id: &str) -> bool {
        let Ok(connection) = self.store.lock_connection() else {
            return false;
        };
        connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations AS c JOIN threads AS t ON t.id=c.thread_id \
             WHERE c.id=?1 AND c.user_id=?2 AND t.user_id=?2 AND c.purpose='personal' \
               AND t.kind='task' AND t.repository_id IS NULL AND t.state='active' \
               AND c.deleted_at IS NULL AND c.archived_at IS NULL AND t.deleted_at IS NULL \
               AND NOT EXISTS(SELECT 1 FROM orchestration_worker_attempts AS a \
                 JOIN orchestration_workers AS w ON w.id=a.worker_id \
                 WHERE a.child_conversation_id=c.id AND w.parent_worker_id IS NOT NULL))",
            rusqlite::params![conversation_id, user_id], |row| row.get(0),
        ).unwrap_or(false)
    }

    /// Instruction selection only; existing capability admission remains authoritative.
    pub fn is_personal_worker(&self, user_id: &str, conversation_id: &str) -> bool {
        let Ok(connection) = self.store.lock_connection() else {
            return false;
        };
        connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations child
             JOIN orchestration_worker_attempts attempt ON attempt.child_conversation_id=child.id
             JOIN orchestration_workers worker ON worker.id=attempt.worker_id
               AND worker.current_generation=attempt.generation
             JOIN runs run ON run.id=worker.run_id AND run.user_id=child.user_id AND run.thread_id=child.thread_id
             JOIN conversations root ON root.id=run.parent_conversation_id
               AND root.user_id=run.user_id AND root.thread_id=run.thread_id
             JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
             WHERE child.id=?1 AND child.user_id=?2 AND child.deleted_at IS NULL AND child.archived_at IS NULL
               AND child.state NOT IN ('closed','failed') AND attempt.state='running'
               AND attempt.interface_mode='managed' AND worker.parent_worker_id IS NOT NULL
               AND worker.state='active' AND worker.turn_phase<>'settling' AND worker.children_closed_at_ms IS NULL
               AND run.trigger='chat' AND run.phase='running' AND run.repository_id IS NULL
               AND run.children_closed_at_ms IS NULL AND root.purpose='personal'
               AND root.deleted_at IS NULL AND root.archived_at IS NULL
               AND thread.kind='task' AND thread.repository_id IS NULL AND thread.loop_id IS NULL
               AND thread.state='active' AND thread.deleted_at IS NULL)",
            rusqlite::params![conversation_id, user_id], |row| row.get(0),
        ).unwrap_or(false)
    }
}
