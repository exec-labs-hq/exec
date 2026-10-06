use uuid::Uuid;

use crate::reliability::ServiceError;
use crate::store::tasks::TaskPage;
use crate::store::{Store, Thread, ThreadKind};

use super::service::TaskService;

pub fn load_tasks_for_user(
    service: &TaskService,
    store: &Store,
    user_id: &str,
    cursor: Option<&str>,
    limit: i64,
) -> Result<TaskPage, ServiceError> {
    let scope = match store.task_scope(user_id).map_err(internal_task_error)? {
        Some(scope) => scope,
        None => {
            let scope_id = Uuid::new_v4().to_string();
            let directory = service.new_scope(&scope_id).map_err(internal_task_error)?;
            let now = chrono::Utc::now().timestamp();
            let candidate = Thread {
                loop_info: None,
                id: scope_id,
                repository_id: None,
                kind: ThreadKind::Task,
                title: "Tasks".into(),
                branch: String::new(),
                worktree_path: directory.path.to_string_lossy().into_owned(),
                last_active: now,
                pinned: false,
                created_at: now,
                updated_at: now,
                state: "active".into(),
                archive_commit: None,
                archived_at: None,
            };
            let (scope, inserted) = store
                .ensure_task_scope(user_id, &candidate)
                .map_err(internal_task_error)?;
            if inserted {
                directory.commit();
            }
            scope
        }
    };
    service
        .resolve_execution_directory(&scope)
        .map_err(internal_task_error)?;
    store
        .tasks_page(user_id, &scope.id, cursor, limit)
        .map_err(|error| {
            if error == "Task cursor is malformed" {
                ServiceError::new(
                    "invalid_cursor",
                    "The task list could not continue. Reload it and try again.",
                    true,
                )
            } else {
                internal_task_error(error)
            }
        })
}

fn internal_task_error(_error: String) -> ServiceError {
    ServiceError::internal()
}

/// Archives remain readable even if their shared execution folder is missing.
pub fn load_archived_tasks_for_user(
    store: &Store,
    user: &str,
    cursor: Option<&str>,
    limit: i64,
) -> Result<TaskPage, ServiceError> {
    let Some(scope) = store.task_scope(user).map_err(internal_task_error)? else {
        return Ok(TaskPage {
            scope_id: String::new(),
            tasks: Vec::new(),
            next_cursor: None,
        });
    };
    store
        .archived_tasks_page(user, &scope.id, cursor, limit)
        .map_err(internal_task_error)
}
