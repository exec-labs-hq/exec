use super::*;

struct IdleRemovalLease;
impl ArchiveLease for IdleRemovalLease {}

async fn clean_idle_fixture(f: &Fixture) {
    let store = f.store.clone();
    let thread = store.thread("user-1", "thread-1").unwrap().unwrap();
    let expected = thread.clone();
    let request = InactiveWorktreeArchive {
        operations: Arc::new(OperationManager::default()),
        store: store.clone(),
        private_roots: f.private.clone(),
        visible_roots: f.visible.clone(),
        user_id: "user-1".into(),
    };
    request
        .run(
            thread,
            move |_| {
                store
                    .claim_inactive_worktree_archive("user-1", &expected, i64::MAX)
                    .map_err(|_| db_error())
            },
            Arc::new(|| true),
            |_| Some(Box::new(IdleRemovalLease)),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn inactive_worktree_cleanup_restores_local_commit_and_history() {
    let f = Fixture::new(true);
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    git(
        &f.folder,
        &[
            "-c",
            "user.name=QA",
            "-c",
            "user.email=qa@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "unpublished work",
        ],
    );
    let commit = git(&f.folder, &["rev-parse", "HEAD"]);
    clean_idle_fixture(&f).await;
    assert!(!f.folder.exists());
    assert_eq!(
        git(
            &f.repository,
            &["rev-parse", "refs/exec-archive-heads/thread-1"]
        ),
        commit
    );
    assert!(f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(git(&f.folder, &["rev-parse", "HEAD"]), commit);
    assert_eq!(
        std::fs::read_to_string(f.private.conversations.join("conversation-1/output.txt")).unwrap(),
        "private history"
    );
}

#[tokio::test]
async fn inactive_worktree_cleanup_keeps_ignored_local_data() {
    let f = Fixture::new(true);
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    let info = f.repository.join(".git/info/exclude");
    std::fs::write(info, ".env\n").unwrap();
    let local = f.folder.join(".env");
    std::fs::write(&local, "ONLY_ON_THIS_DEVICE=1\n").unwrap();
    clean_idle_fixture(&f).await;
    assert_eq!(
        std::fs::read_to_string(local).unwrap(),
        "ONLY_ON_THIS_DEVICE=1\n"
    );
    assert!(f
        .store
        .active_repository_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
}
