//! Disposable real Git proof: cleanup snapshots changes and restores them.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::event_sink::NullEventSink;
use exec_domain::operation::{OperationManager, OperationState};
use exec_domain::paths::{PrivateRoots, VisibleRoots};
use exec_domain::pty::PtyManager;
use exec_domain::reliability::ServiceError;
use exec_domain::repository_operations::{ArchiveAdmissionFuture, ArchiveLease, ArchiveSupervisor};

use super::tests::achieved_world;
use super::*;
use crate::loop_engine::test_support::NOW;

struct Supervisor(Arc<Store>);
struct Lease;
impl ArchiveLease for Lease {}
impl ArchiveSupervisor for Supervisor {
    fn admit_thread_archive<'a>(
        &'a self,
        user: &'a str,
        thread: &'a str,
    ) -> ArchiveAdmissionFuture<'a> {
        Box::pin(async move {
            assert!(self
                .0
                .achieved_archive_workspace_idle(user, thread)
                .unwrap());
            Ok(Box::new(Lease) as Box<dyn ArchiveLease>)
        })
    }
    fn close_thread_sessions<'a>(
        &'a self,
        _: String,
        _: String,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), ServiceError>> + Send + 'a>>
    {
        Box::pin(async { Ok(()) })
    }
}

struct RealArchive {
    runtime: tokio::runtime::Handle,
    store: Arc<Store>,
    operations: Arc<OperationManager>,
    private: PrivateRoots,
    accepted: Mutex<Option<String>>,
}
impl ArchiveEffects for RealArchive {
    fn start(&self, task: &AchievedArchive, _: &AccountLease) -> Result<String, ArchiveStartError> {
        let snapshot = self
            .runtime
            .block_on(exec_domain::repository_operations::start_archive_worktree(
                self.operations.clone(),
                Arc::new(Supervisor(self.store.clone())),
                Arc::new(NullEventSink),
                self.private.clone(),
                task.thread_id.clone(),
                self.store.clone(),
                task.user_id.clone(),
                PtyManager::new(),
            ))
            .expect("archive start should accept an owned achieved workspace");
        *self.accepted.lock().unwrap() = Some(snapshot.id.clone());
        Ok(snapshot.id)
    }
    fn status(&self, _: &str, id: &str) -> Result<ArchiveOperation, &'static str> {
        Ok(match self.operations.get(id).unwrap().map(|s| s.state) {
            Some(OperationState::Succeeded) => ArchiveOperation::Succeeded,
            Some(state) if state.is_terminal() => ArchiveOperation::Failed,
            Some(_) => ArchiveOperation::Pending,
            None => ArchiveOperation::Missing,
        })
    }
    fn cancel(&self, _: &str, id: &str, _: &AccountLease) {
        let _ = self.operations.request_cancel(id);
    }
}
impl AuthSessionPort for RealArchive {
    fn current_account(
        &self,
    ) -> Result<Option<AccountLease>, exec_domain::auth_session::AccountError> {
        Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        }))
    }
}

fn git(repo: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

fn terminal(operations: &OperationManager, id: &str) -> exec_domain::operation::OperationSnapshot {
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        let snapshot = operations.get(id).unwrap().unwrap();
        if snapshot.state.is_terminal() {
            return snapshot;
        }
        assert!(Instant::now() < until, "operation did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn achievement_cleanup_uses_real_snapshot_receipt_removal_and_restore() {
    let world = achieved_world(true);
    let root = tempfile::tempdir_in("/private/tmp").unwrap();
    let visible = VisibleRoots::from_home(root.path());
    let private = PrivateRoots::from_app_data(&root.path().join("private"));
    let repo = root.path().join("project");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    std::fs::write(repo.join("keep.txt"), "original").unwrap();
    git(&repo, &["add", "keep.txt"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=QA",
            "-c",
            "user.email=qa@example.test",
            "commit",
            "-m",
            "initial",
        ],
    );
    let thread = world.run_text("run-1", "thread_id");
    let path = exec_domain::paths::allocate_worktree_path(&visible, "Exec", "repo-1", &thread);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            &thread,
            path.to_str().unwrap(),
            "main",
        ],
    );
    std::fs::write(path.join("keep.txt"), "edited").unwrap();
    std::fs::write(path.join("new.txt"), "untracked work").unwrap();
    {
        let db = world.store.lock_connection().unwrap();
        db.execute(
            "UPDATE repositories SET path=?1 WHERE id='repo-1'",
            [repo.to_str().unwrap()],
        )
        .unwrap();
        db.execute(
            "UPDATE threads SET worktree_path=?1,branch=?2 WHERE id=?3",
            [path.to_str().unwrap(), thread.as_str(), thread.as_str()],
        )
        .unwrap();
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let operations = Arc::new(OperationManager::default());
    let effects = RealArchive {
        runtime: runtime.handle().clone(),
        store: world.store.clone(),
        operations: operations.clone(),
        private: private.clone(),
        accepted: Mutex::new(None),
    };
    reconcile_achieved_archives(&world.store, &effects, NOW + 1).unwrap();
    // Lifecycle completion can precede the next candidate read; retain the
    // adapter's accepted id rather than assuming the ledger is still pending.
    let id = effects.accepted.lock().unwrap().clone().unwrap();
    let completed = terminal(&operations, &id);
    assert_eq!(completed.state, OperationState::Succeeded, "{completed:?}");
    reconcile_achieved_archives(&world.store, &effects, NOW + 20_000).unwrap();
    assert!(!path.exists());
    let archived = world
        .store
        .archived_thread("user-1", &thread)
        .unwrap()
        .unwrap();
    assert_eq!(archived.state, "archived");
    let reference = format!("refs/exec-archive-heads/{thread}");
    assert_eq!(
        git(&repo, &["show", &format!("{reference}:new.txt")]),
        "untracked work"
    );
    let receipt =
        exec_domain::paths::allocate_archive_receipt_path(&private, "Exec", "repo-1", &thread);
    assert!(receipt.exists());
    let restored = runtime
        .block_on(
            exec_domain::repository_operations::start_restore_archived_worktree(
                operations.clone(),
                Arc::new(Supervisor(world.store.clone())),
                visible,
                private,
                thread.clone(),
                world.store.clone(),
                "user-1".into(),
            ),
        )
        .unwrap();
    let status = terminal(&operations, &restored.id);
    assert_eq!(status.state, OperationState::Succeeded, "{status:?}");
    assert_eq!(
        std::fs::read_to_string(path.join("keep.txt")).unwrap(),
        "edited"
    );
    assert_eq!(
        std::fs::read_to_string(path.join("new.txt")).unwrap(),
        "untracked work"
    );
    assert!(world
        .store
        .achieved_archive_candidates("user-1", NOW + 1_000_000, 20)
        .unwrap()
        .is_empty());
    let report: String = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT markdown FROM loop_run_reports WHERE run_id='run-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(report, "# Saved result");
}
