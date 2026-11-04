//! Archive closes attached managed children even after their attempt ended.
use exec_domain::tasks::archive_task_conversation_for_user;

#[path = "task_archive_ended_fixture.rs"]
mod fixture;
use fixture::Fixture;

#[path = "task_archive_contention_tests.rs"]
mod contention_tests;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_archive_confirms_ended_attached_child_and_root_before_marker_preserving_history()
{
    let f = Fixture::new("personal");
    assert!(f.h.store.pending_stop_operations().unwrap().is_empty());
    let before = f.truth();
    assert_eq!(before.5, 0);
    assert_eq!(
        (before.0.as_str(), before.1, before.2.as_deref()),
        ("stopped", 1, Some("user_stopped"))
    );
    let operations = f.attach(false).await;
    archive_task_conversation_for_user(
        &f.supervisor(),
        f.h.store.clone(),
        "user-1".into(),
        f.h.root_conv.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        f.state(&f.child),
        "closed",
        "an ended worker's native child must close before the archive marker"
    );
    assert_eq!(f.state(&f.h.root_conv), "closed");
    assert!(f.host.current_session_ids("user-1").unwrap().is_empty());
    assert_eq!(
        operations
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, op)| op == "session.close")
            .count(),
        2
    );
    assert_eq!(
        f.truth(),
        before,
        "archival preserves terminal attempt state/generation and history"
    );
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_archive_unconfirmed_ended_child_close_keeps_marker_unset_and_allows_retry() {
    let f = Fixture::new("personal");
    let before = f.truth();
    f.attach(true).await;
    let error = archive_task_conversation_for_user(
        &f.supervisor(),
        f.h.store.clone(),
        "user-1".into(),
        f.h.root_conv.clone(),
    )
    .await
    .err()
    .expect("unconfirmed close must fail");
    assert!(error.retryable);
    assert!(error.message.contains("Try again"));
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_none());
    assert_eq!(f.truth(), before);
    let operations = f.attach(false).await;
    archive_task_conversation_for_user(
        &f.supervisor(),
        f.h.store.clone(),
        "user-1".into(),
        f.h.root_conv.clone(),
    )
    .await
    .unwrap();
    assert_eq!(f.state(&f.child), "closed");
    assert_eq!(
        operations
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, op)| op == "session.close")
            .count(),
        2
    );
    assert_eq!(f.truth(), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn legacy_task_and_project_archive_driver_remain_root_only() {
    for scope in ["legacy", "project"] {
        let f = Fixture::new(scope);
        let before = f.truth();
        let operations = f.attach(false).await;
        let (engine, host, handle, root) = (
            f.h.engine.clone(),
            f.host.clone(),
            tokio::runtime::Handle::current(),
            f.h.root_conv.clone(),
        );
        let lease = tokio::task::spawn_blocking(move || {
            engine.close_task_for_archive(host, &handle, "user-1", "thread-1", &root)
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(f.state(&f.child), "working", "{scope}");
        assert_eq!(f.state(&f.h.root_conv), "closed");
        assert!(f
            .host
            .current_session_ids("user-1")
            .unwrap()
            .contains(&f.child));
        assert_eq!(
            operations
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, op)| op == "session.close")
                .count(),
            1
        );
        assert_eq!(f.truth(), before);
        drop(lease);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_archive_wrong_close_ack_cannot_retire_child_or_commit_marker() {
    let f = Fixture::new("personal");
    let before = f.truth();
    f.attach_wrong_ack().await;
    let error = archive_task_conversation_for_user(
        &f.supervisor(),
        f.h.store.clone(),
        "user-1".into(),
        f.h.root_conv.clone(),
    )
    .await
    .err()
    .expect("an ACK for another conversation is not confirmed close");
    assert!(error.retryable);
    assert_ne!(f.state(&f.h.root_conv), "closed");
    assert_eq!(f.state(&f.child), "working");
    assert!(f
        .host
        .current_session_ids("user-1")
        .unwrap()
        .contains(&f.child));
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_none());
    assert_eq!(f.truth(), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_archive_busy_root_attachment_returns_retry_without_thread_lock_deadlock() {
    let f = Fixture::new("personal");
    f.attach(false).await;
    let held = f
        .host
        .admit_conversation_attachment("user-1", &f.h.root_conv)
        .await
        .unwrap();
    let supervisor = f.supervisor();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(1),
        archive_task_conversation_for_user(
            &supervisor,
            f.h.store.clone(),
            "user-1".into(),
            f.h.root_conv.clone(),
        ),
    )
    .await;
    drop(held);
    let error = result
        .expect("thread WRITE must not await an already-held root attachment gate")
        .err()
        .expect("busy attachment must keep archive pending");
    assert!(error.retryable);
    assert_ne!(f.state(&f.h.root_conv), "closed");
    assert!(f
        .host
        .current_session_ids("user-1")
        .unwrap()
        .contains(&f.h.root_conv));
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_none());
}
