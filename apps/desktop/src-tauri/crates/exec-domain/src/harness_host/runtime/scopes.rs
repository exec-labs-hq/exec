//! Owned execution-scope resolution and ledger execution helpers.

use super::*;

pub(crate) struct ExecutionScope {
    pub(super) working_directory: String,
}

pub(crate) struct PlanExecutionTarget {
    pub(super) scope_id: String,
    pub(super) working_directory: String,
}

pub(crate) async fn owned_plan_repository(
    store: Arc<Store>,
    user_id: String,
    plan_id: String,
    repository_id: String,
) -> Result<PlanExecutionTarget, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let repository = store
            .repository(&user_id, &repository_id)?
            .ok_or_else(|| "repository unavailable".to_string())?;
        if !Path::new(&repository.path).is_dir() {
            return Err("repository unavailable".to_string());
        }
        Ok(PlanExecutionTarget {
            scope_id: format!("plan:{plan_id}"),
            working_directory: repository.path,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "plan_repository_unavailable",
            "Open this plan's repository in Exec, then try again.",
            true,
        )
    })
}

pub(crate) async fn owned_plan_implementation_worktree(
    store: Arc<Store>,
    user_id: String,
    plan_id: String,
) -> Result<PlanExecutionTarget, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let binding = store
            .plan_worktree_binding(&user_id, &plan_id)?
            .ok_or_else(|| "plan worktree unavailable".to_string())?;
        let thread = store
            .thread(&user_id, &binding.thread_id)?
            .ok_or_else(|| "plan thread unavailable".to_string())?;
        if thread.kind != ThreadKind::Repository
            || thread.state != "active"
            || thread.worktree_path != binding.worktree_path
            || !Path::new(&thread.worktree_path).is_dir()
        {
            return Err("plan thread unavailable".to_string());
        }
        Ok(PlanExecutionTarget {
            scope_id: format!("plan:{}", binding.plan_id),
            working_directory: binding.worktree_path,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "plan_worktree_unavailable",
            "This plan does not have an active implementation workspace.",
            true,
        )
    })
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
        Ok(ExecutionScope { working_directory })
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
        LedgerError::Database(_) => ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        ),
    }
}
