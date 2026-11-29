//! Accepted personal stop owns settlement when native create returns cancelled.
use super::super::executor_harness::HarnessManagedExecutor;
use super::super::executor_select::SwarmExecutors;
use super::super::tests::{item, setup, NOW};
use super::super::OrchestrationEngine;
use exec_domain::harness_host::protocol::{
    AcknowledgedResult, HarnessFailure, HarnessFailureCode, HarnessResponse,
};
use exec_domain::harness_host::runtime::{test_support::install_scripted_peer, HarnessHostRuntime};
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::store::orchestration::StopMode;
use exec_domain::tasks::TaskService;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[path = "bind_personal_stop_fixture.rs"]
mod fixture;
use fixture::{AdmissionBarrier, NativeExecutor};

async fn close(engine: Arc<OrchestrationEngine>, now: i64) -> u32 {
    tokio::task::spawn_blocking(move || engine.close_pass(now))
        .await
        .unwrap()
        .unwrap()
}

async fn cancellation(
    scope: &str,
    mutating: bool,
    stop: bool,
    stale_target: bool,
    already_confirmed: bool,
) {
    let personal = scope == "personal";
    let h = setup();
    h.store
        .set_harness_enabled("user-1", "pi", true, NOW / 1000)
        .unwrap();
    if scope != "project" {
        h.store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "UPDATE threads SET repository_id=NULL,kind='task',branch='' WHERE id='thread-1';
             UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conv-root';
             UPDATE conversations SET purpose='personal' WHERE id='conv-root';",
            )
            .unwrap();
    }
    if scope == "legacy" {
        h.store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE conversations SET purpose=NULL WHERE id='conv-root'",
                [],
            )
            .unwrap();
    }
    let tmp = tempfile::tempdir().unwrap();
    let tasks = Arc::new(TaskService::new(tmp.path().join("tasks")).unwrap());
    let (barrier, entered, release) = AdmissionBarrier::new();
    let mut runtime = HarnessHostRuntime::new(
        h.store.clone(),
        tmp.path().join("artifacts"),
        None,
        "test".into(),
    );
    runtime.request_diagnostics = Arc::new(barrier);
    let runtime = Arc::new(runtime);
    let native = Arc::new(NativeExecutor {
        real: HarnessManagedExecutor::new(
            h.store.clone(),
            runtime.clone(),
            tasks,
            tokio::runtime::Handle::current(),
        ),
        quiescent: AtomicBool::new(false),
    });
    let engine = OrchestrationEngine::new(
        h.store.clone(),
        h.service.clone(),
        SwarmExecutors::new(native.clone(), h.terminal.clone()),
        None,
    );
    h.store
        .set_harness_enabled("user-1", "antigravity_cli", true, NOW / 1000)
        .unwrap();
    let mut writer = item("writer", "Change the document");
    writer.agent = Some(if mutating { "antigravity_cli" } else { "pi" }.into());
    if mutating {
        writer.role = Some("implementer".into());
    }
    let accepted = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![writer],
                window: None,
            },
            NOW,
        )
        .unwrap();
    let worker = &accepted.receipts[0].worker_id;
    assert_eq!(engine.launch_pass(NOW + 1).unwrap(), 1);
    let cid: String = h.store.lock_connection().unwrap().query_row(
        "SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",
        [worker], |r| r.get(0),
    ).unwrap();
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(cid.clone()),
        }))
    };
    let (_, operations) = install_scripted_peer(
        &runtime,
        "user-1",
        vec![
            Err(HarnessFailure {
                code: HarnessFailureCode::InvalidRequest,
                message: "This coding conversation was closed before it connected.".into(),
                retryable: true,
            }),
            // One close ack for the cancelled create and one per close pass.
            ack(),
            ack(),
            ack(),
        ],
    );
    let binding = {
        let engine = engine.clone();
        tokio::task::spawn_blocking(move || engine.bind_pass(NOW + 2))
    };
    tokio::task::spawn_blocking(move || entered.recv_timeout(Duration::from_secs(5)).unwrap())
        .await
        .unwrap();
    let operation = if stop {
        let intent = h
            .service
            .stop(&h.root_conv, "/root/writer", StopMode::Stop, NOW + 3)
            .unwrap();
        if stale_target {
            h.store.lock_connection().unwrap().execute(
                "UPDATE orchestration_stop_operation_targets SET generation=2 WHERE operation_id=?1",
                [&intent.operation_id.as_ref().unwrap()],
            ).unwrap();
        }
        if already_confirmed {
            h.store
                .complete_owned_conversation_stop("user-1", &cid, (NOW + 4) / 1000)
                .unwrap();
            assert!(h
                .store
                .settle_confirmed_worker_stop(worker, 1, NOW + 4)
                .unwrap());
            assert!(h
                .store
                .complete_stop_operation(intent.operation_id.as_ref().unwrap(), NOW + 4)
                .unwrap());
        }
        intent.operation_id
    } else {
        None
    };
    release.send(()).unwrap();
    assert_eq!(binding.await.unwrap().unwrap(), 0);
    assert_eq!(operations.lock().unwrap()[0].1, "session.create");
    let state = || {
        h.store.lock_connection().unwrap().query_row(
        "SELECT a.state,a.failure_code,a.ended_at_ms,(SELECT COUNT(*) FROM worktree_write_leases WHERE holder_worker_id=w.id),
           (SELECT COUNT(*) FROM conversation_items WHERE conversation_id=a.child_conversation_id AND kind='error')
         FROM orchestration_workers w JOIN orchestration_worker_attempts a ON a.worker_id=w.id AND a.generation=w.current_generation WHERE w.id=?1",
        [worker], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<i64>>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?)),
    ).unwrap()
    };
    if !personal || !stop || stale_target {
        assert_eq!(state().0, "failed");
        assert_eq!(state().1.as_deref(), Some("spawn_failed"));
        assert_eq!(state().4, 1);
        return;
    }
    if !already_confirmed {
        let view = h
            .store
            .thread_orchestration("user-1", "thread-1", NOW + 4)
            .unwrap()
            .unwrap();
        assert_eq!(
            view.workers
                .iter()
                .find(|w| &w.id == worker)
                .unwrap()
                .liveness,
            exec_domain::store::orchestration::WorkerLiveness::Stopping,
            "an accepted pending stop must not look like a startup failure"
        );
        assert_eq!(
            state(),
            ("running".into(), None, None, i64::from(mutating), 0),
            "pending stop must retain its attempt and write fence"
        );
        assert_eq!(
            close(engine.clone(), NOW + 5).await,
            0,
            "unconfirmed quiescence is not Stopped"
        );
        assert_eq!(
            state(),
            ("running".into(), None, None, i64::from(mutating), 0)
        );
        assert_eq!(h.store.pending_stop_operations().unwrap().len(), 1);
        let revoked: bool = h.store.lock_connection().unwrap().query_row("SELECT revoked_at_ms IS NOT NULL FROM mcp_conversation_capabilities WHERE conversation_id=?1",[&cid],|r|r.get(0)).unwrap();
        assert!(!revoked, "stop retains grant until physical close confirms");
        native.quiescent.store(true, Ordering::SeqCst);
        assert_eq!(close(engine.clone(), NOW + 6).await, 1);
    }
    assert_eq!(state().0, "stopped");
    let child_state: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT state FROM conversations WHERE id=?1", [&cid], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(
        child_state, "closed",
        "a late create failure must preserve confirmed closure"
    );
    assert_eq!(state().1.as_deref(), Some("user_stopped"));
    assert_eq!((state().3, state().4), (0, 0));
    assert!(h.store.pending_stop_operations().unwrap().is_empty());
    let connection = h.store.lock_connection().unwrap();
    let truth: (String, String) = connection
        .query_row(
            "SELECT cause,state FROM orchestration_stop_operations WHERE operation_id=?1",
            [operation.as_ref().unwrap()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(truth, ("user_stopped".into(), "completed".into()));
    let (ended, errors): (i64,i64) = connection.query_row(
        "SELECT COUNT(*),SUM(CASE WHEN event='settled' THEN 1 ELSE 0 END) FROM orchestration_messages WHERE about_worker_id=?1 AND event='settled'",
        [worker], |r|Ok((r.get(0)?,r.get(1)?)),
    ).unwrap();
    assert_eq!((ended, errors), (1, 1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_pending_create_stop_preserves_fence_until_existing_close_confirms() {
    cancellation("personal", true, true, false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_confirmed_stop_ignores_late_create_cancellation() {
    cancellation("personal", true, true, false, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_unrequested_or_other_generation_failure_keeps_failure_truth() {
    cancellation("personal", true, false, false, false).await;
    cancellation("personal", true, true, true, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_cancelled_create_behavior_is_unchanged() {
    cancellation("project", true, true, false, false).await;
    cancellation("legacy", true, true, false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_read_only_create_stop_uses_same_confirmed_stop_truth() {
    cancellation("personal", false, true, false, false).await;
}
