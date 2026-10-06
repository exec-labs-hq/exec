use super::*;
use crate::store::ledger::NewConversationBinding;
use crate::store::PublicUser;
use crate::store::{Store, Thread, ThreadKind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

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
        loop_info: None,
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
        loop_info: None,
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

#[test]
fn archive_task_conversation_is_durable_and_owner_scoped() {
    let temporary = TemporaryDirectory::new();
    let service = TaskService::new(temporary.0.join("work_scopes")).unwrap();
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&test_user()).unwrap();
    store
        .upsert_user(&PublicUser {
            id: "user-2".into(),
            email: "person-two@example.com".into(),
            ..test_user()
        })
        .unwrap();

    let scope_id = Uuid::new_v4().to_string();
    let scope = service.new_scope(&scope_id).unwrap();
    let thread = Thread {
        loop_info: None,
        id: scope_id.clone(),
        repository_id: None,
        kind: ThreadKind::Task,
        title: "Tasks".into(),
        branch: String::new(),
        worktree_path: scope.path.to_string_lossy().into_owned(),
        last_active: 1,
        pinned: false,
        created_at: 1,
        updated_at: 1,
        state: "active".into(),
        archive_commit: None,
        archived_at: None,
    };
    store.ensure_task_scope("user-1", &thread).unwrap();
    scope.commit();
    store
        .create_conversation_binding(NewConversationBinding {
            id: "task-1",
            thread_id: &scope_id,
            user_id: "user-1",
            title: "Durable task",
            title_source: "user",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v1",
            now: 1,
        })
        .unwrap();

    assert!(store
        .archive_task_conversation("user-2", "task-1", 2)
        .is_err());
    assert_eq!(
        store
            .tasks_page("user-1", &thread.id, None, 50)
            .unwrap()
            .tasks
            .len(),
        1
    );

    store
        .archive_task_conversation("user-1", "task-1", 2)
        .unwrap();
    assert!(store
        .tasks_page("user-1", &thread.id, None, 50)
        .unwrap()
        .tasks
        .is_empty());
    assert!(store
        .conversation_binding("user-1", "task-1")
        .unwrap()
        .is_none());
    assert_eq!(
        store
            .purge_tombstoned_conversations("user-1", i64::MAX)
            .unwrap()
            .conversations,
        0,
        "archive is retained history, not a deletion tombstone"
    );
}

struct RecordingArchiveLease;
impl TaskArchiveLease for RecordingArchiveLease {}

struct RecordingArchiveSupervisor {
    store: Arc<Store>,
    closed: Mutex<Vec<(String, String, String)>>,
}

impl TaskArchiveSupervisor for RecordingArchiveSupervisor {
    fn close_task_conversation<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
        conversation_id: &'a str,
    ) -> TaskArchiveCloseFuture<'a> {
        Box::pin(async move {
            // The candidate must still be visible while the process owner
            // acquires its archive lease and closes the session. If archival
            // occurred first, this lookup would fail and expose a live session
            // to a removed conversation.
            assert_eq!(
                self.store
                    .task_archive_candidate(user_id, conversation_id)
                    .expect("candidate is still active"),
                thread_id
            );
            self.closed.lock().expect("record close").push((
                user_id.to_owned(),
                thread_id.to_owned(),
                conversation_id.to_owned(),
            ));
            Ok(Box::new(RecordingArchiveLease) as Box<dyn TaskArchiveLease>)
        })
    }
}

#[tokio::test]
async fn domain_archival_closes_the_scoped_session_before_hiding_the_task() {
    let store = Arc::new(Store::open_in_memory().expect("store"));
    store.upsert_user(&test_user()).expect("user");
    let thread = Thread {
        loop_info: None,
        id: "task-thread".into(),
        repository_id: None,
        kind: ThreadKind::Task,
        title: "Tasks".into(),
        branch: String::new(),
        worktree_path: "/tmp/exec-task-thread".into(),
        last_active: 1,
        pinned: false,
        created_at: 1,
        updated_at: 1,
        state: "active".into(),
        archive_commit: None,
        archived_at: None,
    };
    store
        .ensure_task_scope("user-1", &thread)
        .expect("task scope");
    store
        .create_conversation_binding(NewConversationBinding {
            id: "task-close-first",
            thread_id: &thread.id,
            user_id: "user-1",
            title: "Close first",
            title_source: "user",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v1",
            now: 1,
        })
        .expect("conversation");
    let supervisor = RecordingArchiveSupervisor {
        store: store.clone(),
        closed: Mutex::new(Vec::new()),
    };

    let archived = archive_task_conversation_for_user(
        &supervisor,
        store.clone(),
        "user-1".into(),
        "task-close-first".into(),
    )
    .await
    .expect("archive");

    assert_eq!(archived.conversation_id, "task-close-first");
    assert_eq!(
        *supervisor.closed.lock().expect("recorded close"),
        vec![(
            "user-1".to_string(),
            "task-thread".to_string(),
            "task-close-first".to_string(),
        )]
    );
    assert!(store
        .conversation_binding("user-1", "task-close-first")
        .expect("binding lookup")
        .is_none());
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
