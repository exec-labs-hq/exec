//! Initial startup failures release authority only after native absence is known.
use super::{fixture, Fixture, HarnessResponse, ManagedExecutor};
use exec_domain::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use exec_domain::harness_host::runtime::test_support::install_scripted_peer;
use exec_domain::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};
use exec_domain::store::orchestration::InitialPromptFailure;

fn fail_binding(f: &Fixture) {
    f.h.store.lock_connection().unwrap().execute_batch(
        "CREATE TRIGGER deny_native_bind BEFORE UPDATE OF native_session_id ON conversations
         WHEN NEW.native_session_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture bind failure'); END;",
    ).unwrap();
}

pub(super) fn record(f: &Fixture, code: &'static str) {
    let run =
        f.h.store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT run_id FROM orchestration_workers WHERE id=?1",
                [&f.worker],
                |r| r.get::<_, String>(0),
            )
            .unwrap();
    f.h.service
        .fail_initial_worker_prompt(InitialPromptFailure {
            worker_id: &f.worker,
            generation: 1,
            run_id: &run,
            failure_code: code,
            now_ms: fixture::NOW + 5,
            item: AppendItem {
                id: "initial-cleanup-error",
                conversation_id: &f.cid,
                user_id: "user-1",
                source: ItemSource::Host,
                kind: ItemKind::Error,
                native_event_id: Some("initial-cleanup-error"),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "exec_generated",
                text_content: Some("This agent could not start."),
                payload_json: None,
                now: fixture::NOW / 1000,
            },
        })
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_initial_send_failure_also_requires_native_close() {
    let mut f = Fixture::new(true, false);
    f.operations = install_scripted_peer(
        &f.runtime,
        "user-1",
        vec![
            Ok(f.ready()),
            Err(HarnessFailure {
                code: HarnessFailureCode::InternalError,
                message: "fixture send uncertain".into(),
                retryable: true,
            }),
            Ok(f.ack()),
        ],
    )
    .1;
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.create", "session.send", "session.close"]
    );
    record(&f, error.code);
    assert_eq!(f.state().3, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_wrong_ready_is_closed_before_failure_releases_writer() {
    let mut f = Fixture::new(true, false);
    let mut wrong = f.ready();
    if let HarnessResponse::SessionReadyResult(ref mut ready) = wrong {
        ready.binding.session_id = "foreign-child".into();
    }
    f.peer(vec![wrong, f.ack()]);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .expect_err("wrong Ready cannot authorize the opening");
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.create", "session.close"]
    );
    assert_eq!(f.state().3, 1, "binder has not settled yet");
    record(&f, error.code);
    assert_eq!(f.state(), ("failed".into(), "failed".into(), 0, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_bind_failure_closes_before_ordinary_failure_settlement() {
    let mut f = Fixture::new(true, false);
    fail_binding(&f);
    f.peer(vec![f.ready(), f.ack()]);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(
        f.operations
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1.as_str())
            .collect::<Vec<_>>(),
        vec!["session.create", "session.close"]
    );
    record(&f, error.code);
    assert_eq!(f.state().3, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_failed_cleanup_keeps_durable_retry_and_lease_until_close_ack() {
    let mut f = Fixture::new(true, false);
    fail_binding(&f);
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
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error.code, "startup_cleanup_pending");
    record(&f, error.code);
    assert_eq!(f.state(), ("failed".into(), "failed".into(), 0, 1));
    assert!(!f
        .h
        .store
        .conversation_capability_valid(&f.member_scope, fixture::NOW + 6));
    assert_eq!(f.h.store.pending_stop_operations().unwrap().len(), 1);
    // close_pass asks stop_session and is_quiescent; both confirm physical close.
    f.peer(vec![f.ack(), f.ack()]);
    let engine = f.engine.clone();
    tokio::task::spawn_blocking(move || engine.close_pass(fixture::NOW + 7))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(f.state(), ("failed".into(), "closed".into(), 0, 0));
    let failure:String=f.h.store.lock_connection().unwrap().query_row(
        "SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",
        [&f.worker],|r|r.get(0),
    ).unwrap();
    assert_eq!(failure, "quiescence_unconfirmed");
    assert!(f.h.store.pending_stop_operations().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_readonly_cleanup_cannot_complete_without_physical_close() {
    let mut f = Fixture::with_mutation(true, false, false);
    assert_eq!(f.state().3, 0);
    fail_binding(&f);
    let nack = || {
        Err(HarnessFailure {
            code: HarnessFailureCode::InternalError,
            message: "fixture close unavailable".into(),
            retryable: true,
        })
    };
    f.operations = install_scripted_peer(&f.runtime, "user-1", vec![Ok(f.ready()), nack()]).1;
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let error = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect document", fixture::NOW + 3)
    })
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error.code, "startup_cleanup_pending");
    record(&f, error.code);
    assert_eq!(f.h.store.pending_stop_operations().unwrap().len(), 1);
    f.operations = install_scripted_peer(&f.runtime, "user-1", vec![nack()]).1;
    let engine = f.engine.clone();
    tokio::task::spawn_blocking(move || engine.close_pass(fixture::NOW + 7))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        f.h.store.pending_stop_operations().unwrap().len(),
        1,
        "a read-only target still needs native close proof"
    );
    f.peer(vec![f.ack(), f.ack()]);
    let engine = f.engine.clone();
    tokio::task::spawn_blocking(move || engine.close_pass(fixture::NOW + 8))
        .await
        .unwrap()
        .unwrap();
    assert!(f.h.store.pending_stop_operations().unwrap().is_empty());
    assert_eq!(f.state(), ("failed".into(), "closed".into(), 0, 0));
}
