//! Immutable stop targets fence failure writes, including after confirmed closure.
use crate::store::db_error;
use rusqlite::{params, Connection};

#[cfg(test)]
#[path = "personal_stop_failure_tests.rs"]
mod tests;

pub(super) fn owns(
    db: &Connection,
    worker: &str,
    generation: i64,
    conversation: &str,
    run: &str,
    user: &str,
    failure_code: &str,
) -> Result<bool, String> {
    // The legacy Stop path confirms close before settling its attempt. Only
    // this native executor denial owns that gap; an ordinary error on a closed
    // conversation must retain its existing failure behavior.
    if failure_code == "worker_stop_owned" && db.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_workers worker
         JOIN runs run ON run.id=worker.run_id AND run.user_id=?5
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         JOIN conversations parent ON parent.id=run.parent_conversation_id
           AND parent.user_id=run.user_id AND parent.thread_id=run.thread_id
         JOIN orchestration_worker_attempts bound ON bound.worker_id=worker.id
           AND bound.generation=worker.current_generation
         JOIN conversations child ON child.id=bound.child_conversation_id
           AND child.user_id=run.user_id AND child.thread_id=run.thread_id
         WHERE worker.id=?1 AND worker.current_generation=?2 AND child.id=?3 AND run.id=?4
           AND worker.parent_worker_id IS NOT NULL AND bound.state='running' AND bound.interface_mode='managed'
           AND child.state='closed' AND child.deleted_at IS NULL AND child.archived_at IS NULL
           AND parent.purpose='personal' AND thread.kind='task' AND thread.repository_id IS NULL
           AND thread.branch='' AND thread.loop_id IS NULL AND run.trigger='chat'
           AND run.repository_id IS NULL AND run.loop_id IS NULL)",
        params![worker,generation,conversation,run,user],|r|r.get::<_,bool>(0),
    ).map_err(db_error)? {
        return Ok(true);
    }
    db.query_row("SELECT EXISTS(
        SELECT 1 FROM orchestration_workers worker
        JOIN runs run ON run.id=worker.run_id
        JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
        JOIN conversations parent ON parent.id=run.parent_conversation_id
          AND parent.user_id=run.user_id AND parent.thread_id=run.thread_id
        JOIN orchestration_worker_attempts bound ON bound.worker_id=worker.id AND bound.generation=worker.current_generation
        JOIN conversations child ON child.id=bound.child_conversation_id
          AND child.user_id=run.user_id AND child.thread_id=run.thread_id
        JOIN orchestration_stop_operation_targets target ON target.worker_id=worker.id AND target.generation=bound.generation
        JOIN orchestration_stop_operations stop ON stop.operation_id=target.operation_id AND stop.run_id=run.id
        WHERE worker.id=?1 AND worker.current_generation=?2 AND bound.child_conversation_id=?3 AND run.id=?4 AND run.user_id=?5
          AND parent.purpose='personal' AND thread.kind='task' AND thread.repository_id IS NULL AND thread.loop_id IS NULL
          AND run.repository_id IS NULL AND worker.parent_worker_id IS NOT NULL AND stop.state IN ('pending','completed'))",
        params![worker,generation,conversation,run,user],|r|r.get(0)).map_err(db_error)
}
