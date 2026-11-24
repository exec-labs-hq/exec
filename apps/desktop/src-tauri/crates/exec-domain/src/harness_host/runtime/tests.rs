//! Regression tests for the Harness Host runtime.

use super::*;
use crate::store::{PublicUser, Repository, Thread};

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-scope-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An unknown outcome and a reported failure are different facts.
///
/// After a timeout the work may still be running, so the code must let the
/// caller reclaim a native session that arrives late. User-facing copy is
/// unchanged either way: the distinction is for the desktop, not the reader.
#[test]
fn bridge_errors_are_exposed_as_user_safe_service_errors() {
    let timed_out = service_error(RequestError::TimedOut);
    assert_eq!(timed_out.code, HARNESS_TIMEOUT_CODE);
    assert_eq!(
        timed_out.message,
        "The coding agent did not respond in time."
    );
    assert!(timed_out.retryable);

    let answered = service_error(RequestError::Failed(
        crate::harness_host::protocol::HarnessFailure {
            code: crate::harness_host::protocol::HarnessFailureCode::NotInstalled,
            message: "Codex is not installed.".into(),
            retryable: false,
        },
    ));
    assert_eq!(answered.code, "not_installed");
    assert!(!answered.retryable);
}

#[test]
fn command_history_uses_the_native_slash_token_not_the_internal_id() {
    assert_eq!(
        native_command_text("/compact", Some("focus on tests")).unwrap(),
        "/compact focus on tests"
    );
    assert_eq!(native_command_text("/compact", None).unwrap(), "/compact");
    assert!(native_command_text("claude:compact", None).is_err());
}

#[test]
fn pasted_text_harness_request_uses_the_private_path_not_the_clipboard_body() {
    let path = PathBuf::from("/private/conversations/conv-1/pasted-text.txt");
    let text = text_with_pasted_attachment_paths(
        "Summarize the file.".into(),
        &[PastedTextArtifact {
            id: "artifact-1".into(),
            link_id: "link-1".into(),
            artifact: StoredArtifact {
                sha256: "a".repeat(64),
                byte_count: 14,
                storage_path: path.clone(),
            },
        }],
    );

    assert!(text.contains(path.to_string_lossy().as_ref()));
    assert!(text.contains("Summarize the file."));
    assert!(!text.contains("clipboard body"));
}

#[test]
fn persistence_fault_classification_distinguishes_fatal_and_turn_local() {
    assert_eq!(
        classify_session_persistence_fault(&LedgerError::UnknownConversation),
        Some(SessionFaultScope::Fatal)
    );
    assert_eq!(
        classify_session_persistence_fault(&LedgerError::NotOwned),
        Some(SessionFaultScope::Fatal)
    );
    assert!(is_fatal_session_persistence_fault(
        &LedgerError::UnknownConversation
    ));
    assert!(is_fatal_session_persistence_fault(&LedgerError::NotOwned));

    assert_eq!(
        classify_session_persistence_fault(&LedgerError::InvalidEvent(
            "bad turn correlation".into()
        )),
        Some(SessionFaultScope::RecoverableTurnLocal)
    );
    assert_eq!(
        classify_session_persistence_fault(&LedgerError::TooLarge {
            field: "payload_json",
            bytes: 1_000_000,
        }),
        Some(SessionFaultScope::PermanentTurnLocal)
    );
    assert!(is_turn_local_persistence_fault(&LedgerError::InvalidEvent(
        "bad turn correlation".into()
    )));
    assert!(is_turn_local_persistence_fault(&LedgerError::TooLarge {
        field: "payload_json",
        bytes: 1_000_000,
    }));

    assert_eq!(
        classify_session_persistence_fault(&LedgerError::Database("disk unavailable".into())),
        None
    );
    assert!(!is_session_persistence_fault(&LedgerError::Database(
        "disk unavailable".into()
    )));
}

#[tokio::test]
async fn archive_admission_waits_for_an_already_admitted_execution() {
    let temporary = TemporaryDirectory::new();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temporary.0.join("artifacts"),
        None,
        "test".into(),
    ));
    let execution = runtime.admit_thread_execution("user-1", "thread-1").await;
    let (ready, mut archived) = tokio::sync::oneshot::channel();
    let archive_runtime = runtime.clone();
    tokio::spawn(async move {
        let _archive = archive_runtime
            .admit_thread_archive("user-1", "thread-1")
            .await;
        let _ = ready.send(());
    });

    tokio::task::yield_now().await;
    assert!(
        archived.try_recv().is_err(),
        "archive must wait for admitted work"
    );
    drop(execution);
    tokio::time::timeout(Duration::from_secs(1), archived)
        .await
        .expect("archive must proceed after the admitted request finishes")
        .expect("archive task must signal completion");
}

fn insert_test_user(store: &Store) {
    store
        .upsert_user(&PublicUser {
            id: "user-1".into(),
            email: "person@example.com".into(),
            email_verified: true,
            display_name: "Person".into(),
            given_name: "Person".into(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .unwrap();
}

#[tokio::test]
async fn execution_scope_accepts_code_and_exact_managed_work_directories() {
    let temporary = TemporaryDirectory::new();
    let store = Arc::new(Store::open_in_memory().unwrap());
    insert_test_user(&store);
    let repository_path = temporary.0.join("repository");
    let worktree_path = temporary.0.join("worktree");
    std::fs::create_dir_all(&repository_path).unwrap();
    std::fs::create_dir_all(&worktree_path).unwrap();
    store
        .insert_repository(
            "user-1",
            &Repository {
                id: "repository-1".into(),
                name: "Repository".into(),
                path: repository_path.to_string_lossy().into_owned(),
                base_branch: "main".into(),
                origin: "local".into(),
                remote_url: None,
                color: None,
                avatar_url: None,
                created_at: 1,
                updated_at: 1,
            },
        )
        .unwrap();
    store
        .insert_thread(
            "user-1",
            &Thread {
                loop_info: None,
                id: "thread-1".into(),
                repository_id: Some("repository-1".into()),
                kind: ThreadKind::Repository,
                title: "Code".into(),
                branch: "main".into(),
                worktree_path: worktree_path.to_string_lossy().into_owned(),
                last_active: 1,
                pinned: false,
                created_at: 1,
                updated_at: 1,
                state: "active".into(),
                archive_commit: None,
                archived_at: None,
            },
        )
        .unwrap();

    let managed_root = temporary.0.join("work_scopes");
    let tasks = Arc::new(TaskService::new(managed_root.clone()).unwrap());
    let task_id = Uuid::new_v4().to_string();
    let task_path = managed_root.canonicalize().unwrap().join(&task_id);
    std::fs::create_dir_all(&task_path).unwrap();
    store
        .insert_plain_task_thread(
            "user-1",
            &Thread {
                loop_info: None,
                id: task_id.clone(),
                repository_id: None,
                kind: ThreadKind::Task,
                title: "Tasks".into(),
                branch: String::new(),
                worktree_path: task_path.to_string_lossy().into_owned(),
                last_active: 1,
                pinned: false,
                created_at: 1,
                updated_at: 1,
                state: "active".into(),
                archive_commit: None,
                archived_at: None,
            },
        )
        .unwrap();

    let code = owned_execution_scope(
        store.clone(),
        tasks.clone(),
        "user-1".into(),
        "thread-1".into(),
    )
    .await
    .unwrap();
    assert_eq!(code.working_directory, worktree_path.to_string_lossy());
    let managed = owned_execution_scope(store.clone(), tasks, "user-1".into(), task_id)
        .await
        .unwrap();
    assert_eq!(managed.working_directory, task_path.to_string_lossy());
}

#[tokio::test]
async fn execution_scope_rejects_foreign_and_forged_task_scopes() {
    let temporary = TemporaryDirectory::new();
    let store = Arc::new(Store::open_in_memory().unwrap());
    insert_test_user(&store);
    let tasks = Arc::new(TaskService::new(temporary.0.join("work_scopes")).unwrap());
    let task_id = Uuid::new_v4().to_string();
    let forged = temporary.0.join("outside");
    std::fs::create_dir_all(&forged).unwrap();
    store
        .insert_plain_task_thread(
            "user-1",
            &Thread {
                loop_info: None,
                id: task_id.clone(),
                repository_id: None,
                kind: ThreadKind::Task,
                title: "Forged".into(),
                branch: String::new(),
                worktree_path: forged.to_string_lossy().into_owned(),
                last_active: 1,
                pinned: false,
                created_at: 1,
                updated_at: 1,
                state: "active".into(),
                archive_commit: None,
                archived_at: None,
            },
        )
        .unwrap();

    assert!(owned_execution_scope(
        store.clone(),
        tasks.clone(),
        "user-1".into(),
        task_id.clone(),
    )
    .await
    .is_err());
    assert!(
        owned_execution_scope(store, tasks, "another-user".into(), task_id,)
            .await
            .is_err()
    );
}

#[test]
fn scoped_session_registry_enforces_owner_and_user_ownership() {
    let temporary = TemporaryDirectory::new();
    let runtime = HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temporary.0.join("artifacts"),
        None,
        "test".into(),
    );
    runtime.scoped_sessions.lock().unwrap().insert(
        "session-1".into(),
        ScopedSessionOwnership {
            user_id: "user-1".into(),
            owner_id: "thread-1".into(),
            harness_id: "codex".into(),
            kind: ScopedSessionKind::Document,
            pending_decisions: HashMap::new(),
            canvas: None,
        },
    );

    assert!(runtime
        .require_scoped_session("user-1", "thread-1", "session-1")
        .is_ok());
    assert!(runtime
        .require_scoped_session("user-2", "thread-1", "session-1")
        .is_err());
    assert!(runtime
        .require_scoped_session("user-1", "thread-2", "session-1")
        .is_err());
    assert!(!runtime
        .require_scoped_session_if_present("user-1", "thread-1", "already-closed")
        .unwrap());
    runtime.remove_scoped_session("session-1");
    assert!(runtime
        .require_scoped_session("user-1", "thread-1", "session-1")
        .is_err());
}
