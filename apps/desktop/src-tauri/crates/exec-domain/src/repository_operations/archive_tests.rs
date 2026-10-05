use super::*;
use crate::event_sink::NullEventSink;
use crate::operation::OperationManager;
use std::sync::atomic::{AtomicBool, Ordering};

struct Fixture {
    root: tempfile::TempDir,
    store: Arc<Store>,
    operations: Arc<OperationManager>,
    supervisor: Arc<Supervisor>,
    worktree: PathBuf,
    repository: PathBuf,
}

#[derive(Default)]
struct Supervisor {
    leased: Arc<AtomicBool>,
    closed: AtomicBool,
    create_on_close: Option<PathBuf>,
}

struct Lease(Arc<AtomicBool>);
impl ArchiveLease for Lease {}
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl ArchiveSupervisor for Supervisor {
    fn admit_thread_archive<'a>(&'a self, _: &'a str, _: &'a str) -> ArchiveAdmissionFuture<'a> {
        Box::pin(async move {
            assert!(!self.leased.swap(true, Ordering::SeqCst));
            Ok(Box::new(Lease(self.leased.clone())) as Box<dyn ArchiveLease>)
        })
    }

    fn close_thread_sessions<'a>(
        &'a self,
        _: String,
        _: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send + 'a>> {
        Box::pin(async move {
            assert!(self.leased.load(Ordering::SeqCst));
            if let Some(path) = &self.create_on_close {
                std::fs::create_dir(path).unwrap();
            }
            self.closed.store(true, Ordering::SeqCst);
            Ok(())
        })
    }
}

impl Fixture {
    fn new(create_on_close: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let repository = root.path().join("repository");
        let worktree = root.path().join("worktree");
        std::fs::create_dir(&repository).unwrap();
        let store = Arc::new(crate::store::tests::store_with_conversation());
        let mut repo = store.repository("user-1", "repository-1").unwrap().unwrap();
        repo.id = "real-repository".into();
        repo.path = repository.to_string_lossy().into_owned();
        store.insert_repository("user-1", &repo).unwrap();
        let mut thread = store.thread("user-1", "thread-1").unwrap().unwrap();
        thread.repository_id = Some(repo.id);
        thread.worktree_path = worktree.to_string_lossy().into_owned();
        store.upsert_thread("user-1", &thread).unwrap();
        Self {
            root,
            store,
            operations: Arc::new(OperationManager::default()),
            supervisor: Arc::new(Supervisor {
                create_on_close: create_on_close.then(|| worktree.clone()),
                ..Supervisor::default()
            }),
            worktree,
            repository,
        }
    }

    async fn start(&self, user: &str) -> Result<OperationSnapshot, ServiceError> {
        start_archive_worktree(
            self.operations.clone(),
            self.supervisor.clone(),
            Arc::new(NullEventSink),
            PrivateRoots::from_app_data(&self.root.path().join("private")),
            "thread-1".into(),
            self.store.clone(),
            user.into(),
            PtyManager::new(),
        )
        .await
    }

    async fn archive(&self) -> OperationSnapshot {
        let accepted = self.start("user-1").await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let snapshot = self.operations.get(&accepted.id).unwrap().unwrap();
                if snapshot.state.is_terminal() {
                    return snapshot;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("bounded archive completion")
    }
}

fn git(directory: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(directory)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

#[tokio::test]
async fn missing_worktree_archives_owned_history_without_fabricating_a_commit() {
    let fixture = Fixture::new(false);
    let snapshot = fixture.archive().await;
    assert_eq!(snapshot.state, OperationState::Succeeded, "{snapshot:?}");
    let thread = fixture
        .store
        .load_workspace_with_archives("user-1", true)
        .unwrap()
        .threads
        .remove(0);
    assert_eq!(thread.state, "archived");
    assert_eq!(thread.archive_commit, None);
    assert!(thread.archived_at.is_some());
    assert!(fixture
        .store
        .load_workspace("user-1")
        .unwrap()
        .threads
        .is_empty());
    assert_eq!(
        fixture
            .store
            .load_workspace_with_archives("user-1", true)
            .unwrap()
            .threads
            .len(),
        1
    );
    let conversation = fixture
        .store
        .conversation_binding("user-1", "conversation-1")
        .unwrap()
        .unwrap();
    assert_eq!(conversation.title, "Conversation");
    assert!(!fixture.worktree.exists());
    assert!(fixture.supervisor.closed.load(Ordering::SeqCst));
}

#[tokio::test]
async fn missing_worktree_archive_does_not_admit_another_users_thread() {
    let fixture = Fixture::new(false);
    assert_eq!(
        fixture.start("other-user").await.unwrap_err().code,
        "not_found"
    );
    assert!(!fixture.supervisor.closed.load(Ordering::SeqCst));
    assert_eq!(
        fixture
            .store
            .thread("user-1", "thread-1")
            .unwrap()
            .unwrap()
            .state,
        "active"
    );
}

#[tokio::test]
async fn existing_dirty_worktree_still_saves_changes_before_removal() {
    let fixture = Fixture::new(false);
    git(&fixture.repository, &["init", "-b", "main"]);
    git(
        &fixture.repository,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "Initial",
        ],
    );
    git(
        &fixture.repository,
        &[
            "worktree",
            "add",
            "-b",
            "thread-1",
            fixture.worktree.to_str().unwrap(),
        ],
    );
    std::fs::write(fixture.worktree.join("saved.txt"), "keep my changes").unwrap();
    let snapshot = fixture.archive().await;
    assert_eq!(snapshot.state, OperationState::Succeeded, "{snapshot:?}");
    let thread = fixture
        .store
        .load_workspace_with_archives("user-1", true)
        .unwrap()
        .threads
        .remove(0);
    let commit = thread.archive_commit.unwrap();
    assert_eq!(
        git(
            &fixture.repository,
            &["show", &format!("{commit}:saved.txt")]
        ),
        "keep my changes"
    );
    assert_eq!(
        git(
            &fixture.repository,
            &["rev-parse", "refs/exec-archive-heads/thread-1"]
        ),
        commit
    );
    assert!(!fixture.worktree.exists());
}

#[tokio::test]
async fn worktree_reappearing_during_shutdown_cannot_be_archived_as_missing() {
    let fixture = Fixture::new(true);
    let snapshot = fixture.archive().await;
    assert_eq!(snapshot.state, OperationState::Failed);
    assert!(fixture.worktree.is_dir());
    assert_eq!(
        fixture
            .store
            .thread("user-1", "thread-1")
            .unwrap()
            .unwrap()
            .state,
        "active"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn dangling_worktree_symlink_is_not_an_orphan_archive() {
    let fixture = Fixture::new(false);
    std::os::unix::fs::symlink(fixture.root.path().join("absent-target"), &fixture.worktree)
        .unwrap();
    let snapshot = fixture.archive().await;
    assert_eq!(snapshot.state, OperationState::Failed);
    assert!(std::fs::symlink_metadata(&fixture.worktree)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        fixture
            .store
            .thread("user-1", "thread-1")
            .unwrap()
            .unwrap()
            .state,
        "active"
    );
}
