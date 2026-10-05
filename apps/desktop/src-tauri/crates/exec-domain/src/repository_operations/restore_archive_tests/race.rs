use super::*;

struct RestoreDuringAdmission {
    store: Arc<Store>,
    closes: std::sync::atomic::AtomicUsize,
}
impl ArchiveSupervisor for RestoreDuringAdmission {
    fn admit_thread_archive<'a>(
        &'a self,
        user: &'a str,
        thread: &'a str,
    ) -> ArchiveAdmissionFuture<'a> {
        Box::pin(async move {
            let saved = self.store.archived_thread(user, thread).unwrap().unwrap();
            self.store
                .restore_archived_thread(
                    user,
                    thread,
                    saved.archive_commit.as_deref().unwrap(),
                    &saved.worktree_path,
                )
                .unwrap();
            Supervisor.admit_thread_archive(user, thread).await
        })
    }
    fn close_thread_sessions<'a>(
        &'a self,
        _: String,
        _: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send + 'a>> {
        Box::pin(async move {
            self.closes
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        })
    }
}

#[tokio::test]
async fn queued_deletion_does_not_close_sessions_after_restore_wins_admission() {
    let f = Fixture::new(true);
    let supervisor = Arc::new(RestoreDuringAdmission {
        store: f.store.clone(),
        closes: std::sync::atomic::AtomicUsize::new(0),
    });
    let operations = Arc::new(OperationManager::default());
    let accepted = start_delete_archived_worktree(
        operations.clone(),
        supervisor.clone(),
        Arc::new(NullEventSink),
        f.private.clone(),
        f.visible.clone(),
        "thread-1".into(),
        f.store.clone(),
        "user-1".into(),
        PtyManager::new(),
    )
    .await
    .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while !operations
            .get(&accepted.id)
            .unwrap()
            .unwrap()
            .state
            .is_terminal()
        {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        supervisor.closes.load(std::sync::atomic::Ordering::SeqCst),
        0
    );
    assert!(f
        .private
        .conversations
        .join("conversation-1/output.txt")
        .exists());
}
