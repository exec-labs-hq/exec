//! The Personal work item that exactly owns an executing chat, derived only from native ledgers.
//! The answer holds safe identifiers only: no capability, token, grant or session secret.

use super::OrchestrationService;
use serde::{Deserialize, Serialize};

/// The Task and execution identity captured with a resource a Personal agent creates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct PersonalOwner {
    pub user_id: String,
    pub thread_id: String,
    /// The root Personal chat, which is the Task.
    pub task_id: String,
    /// The chat that executed the call: the root itself or a hidden worker's chat.
    pub source_conversation_id: String,
    pub run_id: Option<String>,
    pub worker_id: Option<String>,
    pub generation: Option<i64>,
}

impl OrchestrationService {
    /// `None` for project chats, legacy Tasks, ended or archived work, or anything not exactly owned.
    pub fn personal_owner(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
        scope_run_id: Option<&str>,
    ) -> Option<PersonalOwner> {
        let owner = |task: &str, run, worker, generation| PersonalOwner {
            user_id: user_id.to_owned(),
            thread_id: thread_id.to_owned(),
            task_id: task.to_owned(),
            source_conversation_id: conversation_id.to_owned(),
            run_id: run,
            worker_id: worker,
            generation,
        };
        let connection = self.store.lock_connection().ok()?;
        let thread_matches: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1 AND user_id=?2 AND thread_id=?3)",
                rusqlite::params![conversation_id, user_id, thread_id],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if !thread_matches {
            return None;
        }
        drop(connection);
        if self.is_personal_root(user_id, conversation_id) {
            return Some(owner(
                conversation_id,
                scope_run_id.map(str::to_owned),
                None,
                None,
            ));
        }
        if !self.is_personal_worker(user_id, conversation_id) {
            return None;
        }
        let connection = self.store.lock_connection().ok()?;
        let (root, run, worker, generation): (String, String, String, i64) = connection
            .query_row(
                "SELECT root.id, run.id, worker.id, attempt.generation
                   FROM conversations child
                   JOIN orchestration_worker_attempts attempt ON attempt.child_conversation_id=child.id
                   JOIN orchestration_workers worker ON worker.id=attempt.worker_id
                     AND worker.current_generation=attempt.generation
                   JOIN runs run ON run.id=worker.run_id
                   JOIN conversations root ON root.id=run.parent_conversation_id
                  WHERE child.id=?1 AND child.user_id=?2 AND attempt.state='running'",
                rusqlite::params![conversation_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .ok()?;
        Some(owner(&root, Some(run), Some(worker), Some(generation)))
    }
}
