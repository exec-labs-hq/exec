use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tauri::State;
use uuid::Uuid;

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::tasks::TaskPage;
use crate::store::{Store, Thread, ThreadKind};

const TASK_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) struct TaskService {
    root: PathBuf,
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn load_tasks(
    service: State<'_, Arc<TaskService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    cursor: Option<String>,
    limit: i64,
) -> Result<TaskPage, ServiceError> {
    let user_id = current_user(&auth)?;
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_task(move || {
        let scope = match store.task_scope(&user_id).map_err(internal_task_error)? {
            Some(scope) => scope,
            None => {
                let scope_id = Uuid::new_v4().to_string();
                let directory = service.new_scope(&scope_id).map_err(internal_task_error)?;
                let now = chrono::Utc::now().timestamp();
                let candidate = Thread {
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
                    .ensure_task_scope(&user_id, &candidate)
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
            .tasks_page(&user_id, &scope.id, cursor.as_deref(), limit)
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
    })
    .await
}

impl TaskService {
    pub(crate) fn new(root: PathBuf) -> Result<Self, String> {
        create_private_directory(&root)?;
        let root = root
            .canonicalize()
            .map_err(|_| "managed Task root is unavailable".to_string())?;
        Ok(Self { root })
    }

    fn new_scope(&self, scope_id: &str) -> Result<OwnedScopeDirectory, String> {
        validate_scope_id(scope_id)?;
        let path = self.root.join(scope_id);
        if path.exists() {
            return Err("managed Task scope already exists".to_string());
        }
        create_private_directory(&path)?;
        let canonical = path
            .canonicalize()
            .map_err(|_| "managed Task scope is unavailable".to_string())?;
        if canonical.parent() != Some(self.root.as_path()) {
            let _ = std::fs::remove_dir(&canonical);
            return Err("managed Task scope escaped its root".to_string());
        }
        Ok(OwnedScopeDirectory {
            root: self.root.clone(),
            path: canonical,
            committed: false,
        })
    }

    pub(crate) fn resolve_execution_directory(&self, thread: &Thread) -> Result<PathBuf, String> {
        if thread.kind != ThreadKind::Task
            || thread.repository_id.is_some()
            || !thread.branch.is_empty()
        {
            return Err("invalid Task scope".to_string());
        }
        validate_scope_id(&thread.id)?;
        let expected = self.root.join(&thread.id);
        if Path::new(&thread.worktree_path) != expected {
            return Err("managed Task scope path does not match its identity".to_string());
        }
        let canonical = expected
            .canonicalize()
            .map_err(|_| "managed Task scope is unavailable".to_string())?;
        if canonical.parent() != Some(self.root.as_path()) {
            return Err("managed Task scope escaped its root".to_string());
        }
        Ok(canonical)
    }

    pub(crate) fn reconcile_orphans(&self, store: &Store) -> Result<(), String> {
        let live_paths = store
            .live_task_scope_paths()?
            .into_iter()
            .map(PathBuf::from)
            .collect::<HashSet<_>>();
        for entry in std::fs::read_dir(&self.root).map_err(|error| error.to_string())? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    eprintln!("[tasks] skipped one managed scope during cleanup: {error}");
                    continue;
                }
            };
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    eprintln!("[tasks] skipped one managed scope during cleanup: {error}");
                    continue;
                }
            };
            if !metadata.is_dir() {
                continue;
            }
            let path = entry.path();
            if path.parent() != Some(self.root.as_path()) || live_paths.contains(&path) {
                continue;
            }
            if let Err(error) = std::fs::remove_dir_all(&path) {
                eprintln!("[tasks] skipped one orphaned managed scope during cleanup: {error}");
            }
        }
        Ok(())
    }
}

struct OwnedScopeDirectory {
    root: PathBuf,
    path: PathBuf,
    committed: bool,
}

impl OwnedScopeDirectory {
    fn commit(mut self) -> PathBuf {
        self.committed = true;
        self.path.clone()
    }
}

impl Drop for OwnedScopeDirectory {
    fn drop(&mut self) {
        if self.committed || self.path.parent() != Some(self.root.as_path()) {
            return;
        }
        if let Err(error) = std::fs::remove_dir_all(&self.path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[tasks] failed to clean an uncommitted managed scope: {error}");
            }
        }
    }
}

fn validate_scope_id(value: &str) -> Result<(), String> {
    let parsed = Uuid::parse_str(value).map_err(|_| "invalid Task scope identity".to_string())?;
    if parsed.to_string() != value {
        return Err("invalid Task scope identity".to_string());
    }
    Ok(())
}

fn create_private_directory(path: &Path) -> Result<(), String> {
    if path.exists() {
        if !path.is_dir() {
            return Err("managed Task path is not a directory".to_string());
        }
    } else {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path).map_err(|error| error.to_string())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

async fn run_task<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(TASK_COMMAND_TIMEOUT, task)
        .await
        .map_err(|_| {
            ServiceError::new(
                "timed_out",
                "The task list did not finish updating in time. Try again.",
                true,
            )
        })?
        .map_err(|_| ServiceError::internal())?
}

fn current_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new("authentication_required", "Sign in to manage Tasks.", false)
    })
}

fn internal_task_error(_error: String) -> ServiceError {
    ServiceError::internal()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::PublicUser;

    struct TemporaryDirectory(PathBuf);

    impl TemporaryDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("exec-task-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TemporaryDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn managed_scope_is_private_contained_and_cleaned_before_commit() {
        let temporary = TemporaryDirectory::new();
        let service = TaskService::new(temporary.0.join("work_scopes")).unwrap();
        let scope_id = Uuid::new_v4().to_string();
        let scope_path = {
            let scope = service.new_scope(&scope_id).unwrap();
            assert_eq!(scope.path.parent(), Some(service.root.as_path()));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    scope.path.metadata().unwrap().permissions().mode() & 0o777,
                    0o700
                );
            }
            scope.path.clone()
        };
        assert!(!scope_path.exists());
        assert!(service.new_scope("../../outside").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn resolve_execution_directory_rejects_symbolic_link_escape() {
        use std::os::unix::fs::symlink;

        let temporary = TemporaryDirectory::new();
        let service = TaskService::new(temporary.0.join("work_scopes")).unwrap();
        let scope_id = Uuid::new_v4().to_string();
        let scope = service.new_scope(&scope_id).unwrap();
        let path = scope.path.clone();
        scope.commit();
        std::fs::remove_dir_all(&path).unwrap();
        symlink(&temporary.0, &path).unwrap();
        let thread = Thread {
            id: scope_id,
            repository_id: None,
            kind: ThreadKind::Task,
            title: "Tasks".into(),
            branch: String::new(),
            worktree_path: path.to_string_lossy().into_owned(),
            last_active: 1,
            pinned: false,
            created_at: 1,
            updated_at: 1,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        assert!(service.resolve_execution_directory(&thread).is_err());
    }

    #[test]
    fn orphan_reconciliation_removes_only_unreferenced_scope_directories() {
        let temporary = TemporaryDirectory::new();
        let service = TaskService::new(temporary.0.join("work_scopes")).unwrap();
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&test_user()).unwrap();

        let live_id = Uuid::new_v4().to_string();
        let live = service.new_scope(&live_id).unwrap();
        let live_path = live.path.clone();
        let thread = Thread {
            id: live_id,
            repository_id: None,
            kind: ThreadKind::Task,
            title: "Tasks".into(),
            branch: String::new(),
            worktree_path: live_path.to_string_lossy().into_owned(),
            last_active: 1,
            pinned: false,
            created_at: 1,
            updated_at: 1,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store.ensure_task_scope("user-1", &thread).unwrap();
        live.commit();

        let orphan = service.new_scope(&Uuid::new_v4().to_string()).unwrap();
        let orphan_path = orphan.path.clone();
        orphan.commit();

        service.reconcile_orphans(&store).unwrap();
        assert!(live_path.is_dir());
        assert!(!orphan_path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn orphan_reconciliation_skips_unreadable_entries_without_failing_boot_cleanup() {
        use std::os::unix::fs::symlink;

        let temporary = TemporaryDirectory::new();
        let service = TaskService::new(temporary.0.join("work_scopes")).unwrap();
        let store = Store::open_in_memory().unwrap();
        let broken_link = service.root.join("broken-entry");
        symlink(service.root.join("missing-target"), &broken_link).unwrap();

        service.reconcile_orphans(&store).unwrap();
        assert!(std::fs::symlink_metadata(&broken_link).is_ok());
    }

    fn test_user() -> PublicUser {
        PublicUser {
            id: "user-1".into(),
            email: "person@example.com".into(),
            email_verified: true,
            display_name: "Person".into(),
            given_name: "Per".into(),
            family_name: "Son".into(),
            avatar_url: String::new(),
        }
    }
}
