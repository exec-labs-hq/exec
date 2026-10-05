use super::*;
use crate::event_sink::NullEventSink;
use crate::operation::OperationManager;

pub(super) struct Supervisor;
struct Lease;
impl ArchiveLease for Lease {}
impl ArchiveSupervisor for Supervisor {
    fn admit_thread_archive<'a>(&'a self, _: &'a str, _: &'a str) -> ArchiveAdmissionFuture<'a> {
        Box::pin(async { Ok(Box::new(Lease) as Box<dyn ArchiveLease>) })
    }
    fn close_thread_sessions<'a>(
        &'a self,
        _: String,
        _: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send + 'a>> {
        Box::pin(async { Ok(()) })
    }
}
pub(super) struct Fixture {
    _root: tempfile::TempDir,
    pub(super) private: PrivateRoots,
    pub(super) visible: VisibleRoots,
    pub(super) store: Arc<Store>,
    pub(super) repository: PathBuf,
    pub(super) folder: PathBuf,
    pub(super) receipt: PathBuf,
}
pub(super) fn git(repo: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{:?}: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().into()
}
impl Fixture {
    pub(super) fn new(saved: bool) -> Self {
        let root = tempfile::tempdir_in("/private/tmp").unwrap();
        let private = PrivateRoots::from_app_data(&root.path().join("private"));
        let visible = VisibleRoots::from_home(root.path());
        let repository = root.path().join("project");
        std::fs::create_dir(&repository).unwrap();
        git(&repository, &["init", "-b", "main"]);
        std::fs::write(repository.join("keep.txt"), "project data").unwrap();
        git(&repository, &["add", "keep.txt"]);
        git(
            &repository,
            &[
                "-c",
                "user.name=QA",
                "-c",
                "user.email=qa@example.com",
                "commit",
                "-m",
                "initial",
            ],
        );
        let head = git(&repository, &["rev-parse", "HEAD"]);
        let store = Arc::new(crate::store::tests::store_with_conversation());
        let mut repo = store.repository("user-1", "repository-1").unwrap().unwrap();
        repo.path = repository.to_string_lossy().into_owned();
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE repositories SET path=?1 WHERE id=?2",
                rusqlite::params![repo.path, repo.id],
            )
            .unwrap();
        let folder =
            crate::paths::allocate_worktree_path(&visible, &repo.name, &repo.id, "thread-1");
        let mut thread = store.thread("user-1", "thread-1").unwrap().unwrap();
        thread.worktree_path = folder.to_string_lossy().into_owned();
        store.upsert_thread("user-1", &thread).unwrap();
        store.mark_thread_archiving("user-1", "thread-1").unwrap();
        if saved {
            store
                .finish_thread_archive("user-1", "thread-1", &head, 1)
                .unwrap();
            git(&repository, &["branch", "thread-1"]);
            git(
                &repository,
                &["update-ref", "refs/exec-archive-heads/thread-1", &head],
            );
        } else {
            store
                .finish_missing_thread_archive("user-1", "thread-1", 1)
                .unwrap();
        }
        let receipt =
            crate::paths::allocate_archive_receipt_path(&private, &repo.name, &repo.id, "thread-1");
        if saved {
            std::fs::create_dir_all(receipt.parent().unwrap()).unwrap();
            std::fs::write(
                &receipt,
                serde_json::to_vec(&serde_json::json!({
                    "threadId":"thread-1", "repositoryId": repo.id, "branch": "thread-1",
                    "worktreePath": folder, "archiveCommit": head,
                    "archiveRef": "refs/exec-archive-heads/thread-1", "archivedAt": 1,
                }))
                .unwrap(),
            )
            .unwrap();
        }
        let chat = private.conversations.join("conversation-1");
        std::fs::create_dir_all(&chat).unwrap();
        std::fs::write(chat.join("output.txt"), "private history").unwrap();
        let shared = private.root.join("handoffs");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("keep.md"), "shared fork snapshot").unwrap();
        Self {
            _root: root,
            private,
            visible,
            store,
            repository,
            folder,
            receipt,
        }
    }
    pub(super) async fn delete(&self, user: &str) -> Result<OperationSnapshot, ServiceError> {
        let operations = Arc::new(OperationManager::default());
        let accepted = start_delete_archived_worktree(
            operations.clone(),
            Arc::new(Supervisor),
            Arc::new(NullEventSink),
            self.private.clone(),
            self.visible.clone(),
            "thread-1".into(),
            self.store.clone(),
            user.into(),
            PtyManager::new(),
        )
        .await?;
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let status = operations.get(&accepted.id).unwrap().unwrap();
                if status.state.is_terminal() {
                    return status;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .map_err(|_| db_error())
    }
}
