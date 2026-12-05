//! A transient SQLite read fault after Ready must not lose native cleanup ownership.
use super::{cleanup_tests::record, fixture, Fixture, ManagedExecutor};
use exec_domain::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use exec_domain::harness_host::runtime::test_support::install_scripted_peer;
use rusqlite::hooks::{Action, AuthAction, AuthContext, Authorization};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

fn fault_after_binding(f: &Fixture) -> Arc<AtomicBool> {
    let bound = Arc::new(AtomicBool::new(false));
    let updated = bound.clone();
    let denied = Arc::new(AtomicBool::new(false));
    let fault = denied.clone();
    let mut db = f.h.store.lock_connection().unwrap();
    db.update_hook(Some(move |action, _: &str, table: &str, _| {
        if action == Action::SQLITE_UPDATE && table == "conversations" {
            updated.store(true, Ordering::SeqCst);
        }
    }))
    .unwrap();
    db.authorizer(Some(move |context: AuthContext<'_>| match context.action {
        AuthAction::Read {
            table_name: "orchestration_stop_operation_targets",
            ..
        } if bound.load(Ordering::SeqCst) && !fault.swap(true, Ordering::SeqCst) => {
            Authorization::Deny
        }
        _ => Authorization::Allow,
    }))
    .unwrap();
    denied
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn post_ready_scope_storage_error_compensates_before_failure_releases_writer() {
    let mut f = Fixture::new(true, false);
    f.peer(vec![f.ready(), f.ack()]);
    let denied = fault_after_binding(&f);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert!(
        denied.load(Ordering::SeqCst),
        "fault must occur after binding Ready"
    );
    assert_eq!(error.code, "initial_delivery_unavailable");
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.create", "session.close"],
        "a recovered read fault still needs native close"
    );
    assert_eq!(f.state(), ("running".into(), "closed".into(), 0, 1));
    record(&f, error.code);
    assert_eq!(f.state(), ("failed".into(), "failed".into(), 0, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn post_ready_scope_storage_error_nack_retains_durable_cleanup_and_writer() {
    let mut f = Fixture::new(true, false);
    f.operations = install_scripted_peer(
        &f.runtime,
        "user-1",
        vec![
            Ok(f.ready()),
            Err(HarnessFailure {
                code: HarnessFailureCode::InternalError,
                message: "fixture close unavailable".into(),
                retryable: true,
            }),
        ],
    )
    .1;
    let denied = fault_after_binding(&f);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert!(denied.load(Ordering::SeqCst));
    assert_eq!(error.code, "startup_cleanup_pending");
    record(&f, error.code);
    assert_eq!(f.state(), ("failed".into(), "failed".into(), 0, 1));
    assert_eq!(f.h.store.pending_stop_operations().unwrap().len(), 1);
    assert!(!f
        .h
        .store
        .conversation_capability_valid(&f.member_scope, fixture::NOW + 6));
    f.peer(vec![f.ack(), f.ack()]);
    let engine = f.engine.clone();
    tokio::task::spawn_blocking(move || engine.close_pass(fixture::NOW + 7))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(f.state(), ("failed".into(), "closed".into(), 0, 0));
    assert!(f.h.store.pending_stop_operations().unwrap().is_empty());
}
