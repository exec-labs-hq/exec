//! The Exec tools capability a chat is given when it is reattached.
//!
//! A capability is never stored, so a process that is started again cannot recover the one it had.
//! Without a fresh one it holds no Exec tools at all: no orchestration, no browser. That is what a
//! chat saw after a host restart, an app restart, or fifteen idle minutes.

use super::*;
use crate::sessions::requirements::supports_exec_mcp;

#[cfg(test)]
#[path = "personal_worker_resume_tests.rs"]
mod personal_worker_tests;

/// What a reattached chat's new process is started with, if anything.
///
/// Only the person's own chat gets one, the same chats that get one when created. A delegated
/// worker's capability comes from the engine that launched it, a Loop's from the Loop, and
/// a Plan-mode chat gets none until the person starts implementation.
pub(crate) async fn prepare_resume_capability(
    runtime: &HarnessHostRuntime,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    harness_id: &str,
    is_planning: bool,
) -> Result<Option<String>, ServiceError> {
    if is_planning || !supports_exec_mcp(harness_id) {
        return Ok(None);
    }
    // A process that is still attached runs on the capability it already holds, and issuing a new
    // one revokes it. Callers hold the conversation's attachment gate, so this cannot change
    // between the check and the issue. While the host is still starting its sessions are not yet
    // known, and the error is returned rather than guessed at.
    if runtime
        .current_session_ids(user_id)?
        .iter()
        .any(|id| id == conversation_id)
    {
        return Ok(None);
    }
    let store = runtime.store.clone();
    let (user_id, thread_id, conversation_id) = (
        user_id.to_owned(),
        thread_id.to_owned(),
        conversation_id.to_owned(),
    );
    run_ledger(move || {
        let now_ms = chrono::Utc::now().timestamp_millis();
        issue_resume_capability(&store, &user_id, &thread_id, &conversation_id, now_ms)
    })
    .await
}

/// The ledger half of [`prepare_resume_capability`]: the capability, or `None` for a conversation
/// that is not the person's own repository chat or personal Task.
pub(super) fn issue_resume_capability(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<Option<String>, LedgerError> {
    if let Some(secret) = store
        .issue_personal_worker_resume_capability(user_id, thread_id, conversation_id, now_ms)
        .map_err(LedgerError::Database)?
    {
        return Ok(Some(secret));
    }
    let Some(thread) = store
        .thread(user_id, thread_id)
        .map_err(LedgerError::Database)?
    else {
        return Ok(None);
    };
    if !matches!(thread.kind, ThreadKind::Repository)
        && !is_personal_task_conversation(store, user_id, thread_id, conversation_id)?
    {
        return Ok(None);
    }
    if is_loop_or_delegated(store, thread_id, conversation_id)? {
        return Ok(None);
    }
    issue_interactive_capability(store, user_id, thread_id, conversation_id, "Chat", now_ms)
        .map(Some)
}

/// Whether the conversation belongs to a Loop, or is the chat of a worker some other agent started.
fn is_loop_or_delegated(
    store: &Store,
    thread_id: &str,
    conversation_id: &str,
) -> Result<bool, LedgerError> {
    let guard = store.lock_connection().map_err(LedgerError::Database)?;
    guard
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id = ?1 AND loop_id IS NOT NULL)
                 OR EXISTS(
                   SELECT 1 FROM orchestration_worker_attempts AS a
                     JOIN orchestration_workers AS w ON w.id = a.worker_id
                    WHERE a.child_conversation_id = ?2 AND w.parent_worker_id IS NOT NULL)",
            [thread_id, conversation_id],
            |row| row.get(0),
        )
        .map_err(|error| LedgerError::Database(error.to_string()))
}
