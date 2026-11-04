//! Physical initial delivery and Stop share one native attachment lifecycle.
use super::*;
use exec_domain::harness_host::runtime::close_conversation_for_archive;
use std::time::Duration;
#[path = "executor_initial_fixture.rs"]
mod fixture;
use fixture::Fixture;
#[path = "executor_initial_capacity_tests.rs"]
mod capacity_tests;
#[path = "executor_initial_cleanup_tests.rs"]
mod cleanup_tests;
#[path = "executor_initial_storage_tests.rs"]
mod storage_tests;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_close_does_not_enter_personal_attachment_serialization() {
    let mut f = Fixture::new(false, false);
    f.peer(vec![f.ack()]);
    let _held = f
        .runtime
        .admit_conversation_attachment("user-1", &f.cid)
        .await
        .unwrap();
    let closed = tokio::time::timeout(
        Duration::from_millis(100),
        close_conversation_for_archive(f.runtime.clone(), "user-1".into(), f.cid.clone()),
    )
    .await;
    assert!(
        closed.is_ok(),
        "project close must keep its existing lock ordering"
    );
    assert!(closed.unwrap().is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_confirmed_stop_prevents_late_initial_create_and_send() {
    let mut f = Fixture::new(true, false);
    f.peer(vec![f.ack(), f.ready(), f.ack(), f.ack()]);
    f.intent();
    close_conversation_for_archive(f.runtime.clone(), "user-1".into(), f.cid.clone())
        .await
        .unwrap();
    f.settle();
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let result = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect the document", fixture::NOW + 5)
    })
    .await
    .unwrap();
    assert!(
        result.is_err(),
        "a confirmed Stop cannot launch a later initial prompt"
    );
    assert_eq!(f.state(), ("stopped".into(), "closed".into(), 0, 0));
    assert!(!f
        .h
        .store
        .conversation_capability_valid(&f.member_scope, fixture::NOW + 5));
    assert!(f.native.tokens.lock().unwrap().is_empty());
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.close"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_initial_create_blocks_stop_until_ready_then_rechecks_intent() {
    let mut f = Fixture::new(true, true);
    f.peer(vec![f.ready(), f.ack(), f.ack()]);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let delivering = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect the document", fixture::NOW + 2)
    });
    f.entered.recv_timeout(Duration::from_secs(2)).unwrap();
    f.intent();
    let (runtime, cid) = (f.runtime.clone(), f.cid.clone());
    let stopping = tokio::spawn(close_conversation_for_archive(
        runtime,
        "user-1".into(),
        cid,
    ));
    tokio::time::sleep(Duration::from_millis(30)).await;
    let premature = stopping.is_finished();
    assert_eq!(
        f.state().3,
        1,
        "Stop waiting for physical close retains lease"
    );
    f.release.send(()).unwrap();
    let delivered = tokio::time::timeout(Duration::from_secs(3), delivering)
        .await
        .unwrap()
        .unwrap();
    let stopped = tokio::time::timeout(Duration::from_secs(3), stopping)
        .await
        .unwrap()
        .unwrap();
    assert!(
        !premature,
        "Stop cannot confirm native absence while initial create owns attachment"
    );
    assert!(stopped.is_ok());
    assert!(
        delivered.is_err(),
        "accepted Stop must be rechecked after native Ready"
    );
    f.settle();
    assert_eq!(f.state(), ("stopped".into(), "closed".into(), 0, 0));
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.create", "session.close"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn superseded_personal_child_cannot_fall_through_to_project_delivery() {
    let mut f = Fixture::new(true, false);
    f.peer(vec![f.ready(), f.ack()]);
    f.h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET current_generation=2 WHERE id=?1",
            [&f.worker],
        )
        .unwrap();
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let delivered = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Stale opening", fixture::NOW + 5)
    })
    .await
    .unwrap();
    assert!(delivered.is_err());
    assert!(f.operations.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_close_wait_does_not_confirm_stop_or_release_lease() {
    let mut f = Fixture::new(true, true);
    f.peer(vec![f.ready(), f.ack()]);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let delivering = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect the document", fixture::NOW + 2)
    });
    f.entered.recv_timeout(Duration::from_secs(2)).unwrap();
    f.intent();
    let close = close_conversation_for_archive(f.runtime.clone(), "user-1".into(), f.cid.clone());
    assert!(tokio::time::timeout(Duration::from_millis(20), close)
        .await
        .is_err());
    assert_ne!(f.state().1, "closed");
    assert_eq!(f.state().3, 1);
    f.release.send(()).unwrap();
    assert!(delivering.await.unwrap().is_err());
    close_conversation_for_archive(f.runtime.clone(), "user-1".into(), f.cid.clone())
        .await
        .unwrap();
    f.settle();
    assert_eq!(f.state(), ("stopped".into(), "closed".into(), 0, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wrong_close_ack_cannot_publish_closed() {
    let mut f = Fixture::new(true, false);
    let mut wrong = f.ack();
    if let HarnessResponse::AcknowledgedResult(ref mut ack) = wrong {
        ack.session_id = Some("another-chat".into());
    }
    f.peer(vec![wrong]);
    let closed =
        close_conversation_for_archive(f.runtime.clone(), "user-1".into(), f.cid.clone()).await;
    assert!(
        closed.is_err(),
        "native close must acknowledge this exact child"
    );
    assert_ne!(f.state().1, "closed");
    assert_eq!(f.state().3, 1, "unconfirmed close retains writer lease");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn healthy_personal_and_project_initial_delivery_still_send_once() {
    for personal in [true, false] {
        let mut f = Fixture::new(personal, false);
        f.peer(vec![f.ready(), f.ack()]);
        let (native, cid) = (f.native.clone(), f.cid.clone());
        let delivered = tokio::task::spawn_blocking(move || {
            native.deliver_prompt(&cid, "Inspect the document", fixture::NOW + 2)
        })
        .await
        .unwrap();
        assert!(
            delivered.is_ok(),
            "healthy initial delivery failed: {delivered:?}"
        );
        assert_eq!(f.state().2, 1);
        assert_eq!(
            f.operations
                .lock()
                .unwrap()
                .iter()
                .map(|r| r.1.as_str())
                .collect::<Vec<_>>(),
            vec!["session.create", "session.send"]
        );
    }
}
