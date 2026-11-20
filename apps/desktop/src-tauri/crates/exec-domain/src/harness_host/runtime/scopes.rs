//! Owned execution-scope resolution and ledger execution helpers.

use super::*;
use crate::orchestration::types::OrchestrationAccess;
use crate::sessions::requirements::supports_exec_mcp;
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::ControlRunRequest;

const INTERACTIVE_GRANT_TTL_MS: i64 = 12 * 60 * 60 * 1000;

pub(crate) struct ExecutionScope {
    pub(super) working_directory: String,
    pub(super) is_repository_thread: bool,
}

/// The checked-out repository a Markdown document session may run in.
///
/// Only an active repository worktree qualifies, which is the same rule the
/// native Markdown file commands enforce. A Task thread is excluded because a
/// document tab cannot exist in one, and admitting it here would widen where a
/// document turn can run for no reachable case.
pub(crate) async fn owned_document_worktree(
    store: Arc<Store>,
    user_id: String,
    thread_id: String,
) -> Result<String, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let thread = store
            .thread(&user_id, &thread_id)
            .map_err(|_| ())?
            .ok_or(())?;
        if thread.kind != ThreadKind::Repository
            || thread.state != "active"
            || !Path::new(&thread.worktree_path).is_dir()
        {
            return Err(());
        }
        Ok(thread.worktree_path)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "workspace_unavailable",
            "The active workspace is unavailable.",
            true,
        )
    })
}

pub(crate) async fn owned_execution_scope(
    store: Arc<Store>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
) -> Result<ExecutionScope, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let thread = store
            .thread(&user_id, &thread_id)?
            .ok_or_else(|| "thread unavailable".to_string())?;
        let is_repository_thread = matches!(thread.kind, ThreadKind::Repository);
        let working_directory = match thread.kind {
            ThreadKind::Repository
                if thread.repository_id.is_some() && !thread.branch.is_empty() =>
            {
                thread.worktree_path
            }
            ThreadKind::Task => tasks
                .resolve_execution_directory(&thread)
                .map(|path| path.to_string_lossy().into_owned())?,
            ThreadKind::Repository => {
                return Err("unsupported thread scope".to_string());
            }
        };
        Ok(ExecutionScope {
            working_directory,
            is_repository_thread,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "workspace_unavailable",
            "This conversation is unavailable. Choose another conversation and try again.",
            false,
        )
    })
}

pub(crate) async fn resolve_conversation_worktree(
    store: Arc<Store>,
    user_id: String,
    conversation_id: String,
    default: String,
) -> Result<String, ServiceError> {
    run_ledger(move || {
        let isolated = store
            .orchestration_isolated_workspace(&user_id, &conversation_id)
            .map_err(LedgerError::Database)?;
        Ok(isolated.map(|ws| ws.path).unwrap_or(default))
    })
    .await
}

/// The file policy of a delegated worker's conversation. A chat's own root agent has none: its
/// worker row is bookkeeping for the swarm, and a restriction there would bind the person's agent.
pub(crate) async fn resolve_conversation_file_policy(
    store: Arc<Store>,
    conversation_id: String,
) -> Result<Option<protocol::HarnessFilePolicy>, ServiceError> {
    run_ledger(move || {
        let guard = store.lock_connection().map_err(LedgerError::Database)?;
        let cap: Option<String> = guard
            .query_row(
                "SELECT w.mutation_capability
                   FROM orchestration_worker_attempts AS a
                   JOIN orchestration_workers AS w ON w.id = a.worker_id
                  WHERE a.child_conversation_id = ?1
                    AND w.parent_worker_id IS NOT NULL
                  ORDER BY a.generation DESC
                  LIMIT 1",
                [&conversation_id],
                |row| row.get(0),
            )
            .ok();
        Ok(match cap.as_deref() {
            Some("read_only") => Some(protocol::HarnessFilePolicy::ReadOnly),
            Some("mutating") => Some(protocol::HarnessFilePolicy::Mutating),
            _ => None,
        })
    })
    .await
}

/// The Delegate capability of a chat's own control run, allocating that run when it has none.
///
/// Create and resume both issue it here, so a chat holds the same Exec tools either way. Issuing
/// replaces any earlier secret for the conversation, so a caller must not issue one for a process
/// that is still running on the old secret.
pub(crate) fn issue_interactive_capability(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    title: &str,
    now_ms: i64,
) -> Result<String, LedgerError> {
    let objective = if title.trim().is_empty() {
        "Chat"
    } else {
        title.trim()
    };
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id,
            thread_id,
            conversation_id,
            objective,
            now_ms,
        })
        .map_err(LedgerError::Database)?;
    let grant = CapabilityGrant {
        run_id: Some(control.run_id),
        orchestration: OrchestrationAccess::Delegate,
        deadline_at_ms: now_ms + INTERACTIVE_GRANT_TTL_MS,
    };
    store
        .issue_conversation_capability(user_id, thread_id, conversation_id, &grant, now_ms)
        .map_err(LedgerError::Database)
}

/// Personal purpose is native-owned metadata; legacy Tasks never gain Exec tools.
pub(super) fn is_personal_task_conversation(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
) -> Result<bool, LedgerError> {
    let guard = store.lock_connection().map_err(LedgerError::Database)?;
    guard
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations AS c
               JOIN threads AS t ON t.id=c.thread_id
              WHERE c.id=?3 AND c.user_id=?1 AND c.deleted_at IS NULL
                AND c.purpose='personal' AND t.id=?2 AND t.user_id=?1
                AND t.kind='task' AND t.deleted_at IS NULL AND t.state='active'
                AND t.loop_id IS NULL)",
            [user_id, thread_id, conversation_id],
            |row| row.get(0),
        )
        .map_err(|error| LedgerError::Database(error.to_string()))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn prepare_conversation_capability(
    store: Arc<Store>,
    user_id: String,
    thread_id: String,
    conversation_id: String,
    harness_id: String,
    title: String,
    is_repository_thread: bool,
    is_planning: bool,
    explicit_grant: Option<CapabilityGrant>,
) -> Result<(Option<String>, bool), ServiceError> {
    run_ledger(move || {
        let now_ms = chrono::Utc::now().timestamp_millis();
        match explicit_grant {
            Some(grant) => {
                let token = store
                    .issue_conversation_capability(
                        &user_id,
                        &thread_id,
                        &conversation_id,
                        &grant,
                        now_ms,
                    )
                    .map_err(LedgerError::Database)?;
                Ok((Some(token), false))
            }
            None if !is_planning
                && supports_exec_mcp(&harness_id)
                && (is_repository_thread
                    || is_personal_task_conversation(
                        &store,
                        &user_id,
                        &thread_id,
                        &conversation_id,
                    )?) =>
            {
                let existing_run = store
                    .control_run_for_conversation(&user_id, &thread_id, &conversation_id)
                    .map_err(LedgerError::Database)?
                    .is_some();
                let token = issue_interactive_capability(
                    &store,
                    &user_id,
                    &thread_id,
                    &conversation_id,
                    &title,
                    now_ms,
                )?;
                Ok((Some(token), !existing_run))
            }
            None => Ok((None, false)),
        }
    })
    .await
}

pub(crate) async fn run_ledger<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, LedgerError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(ledger_error)
}

pub(crate) fn ledger_error(error: LedgerError) -> ServiceError {
    match error {
        LedgerError::CreationRequestConflict => ServiceError::new(
            "creation_request_conflict",
            "This chat request changed. Start a new chat.",
            false,
        ),
        LedgerError::UnknownConversation | LedgerError::NotOwned => ServiceError::new(
            "conversation_unavailable",
            "This coding conversation is no longer available.",
            false,
        ),
        LedgerError::TooLarge { .. } => ServiceError::new(
            "content_too_large",
            "This content is too large to store in the conversation.",
            false,
        ),
        LedgerError::InvalidEvent(_) => ServiceError::internal(),
        LedgerError::Database(code) if code == crate::store::runs::PERSONAL_CHAT_ENDED => {
            ServiceError::new(
                "personal_chat_ended",
                "Start a new chat to continue this work.",
                false,
            )
        }
        LedgerError::Database(_) => ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        ),
    }
}

#[cfg(test)]
#[path = "personal_capability_tests.rs"]
mod personal_capability_tests;
