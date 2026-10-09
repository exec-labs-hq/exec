//! Real EOF must retire the exact process epoch before another request enters.
use super::*;
use crate::harness_host::runtime::{HarnessHostRuntime, RuntimeState};
use crate::store::Store;

fn inventory_request() -> HarnessRequest {
    HarnessRequest::InventoryRefreshRequest(protocol::InventoryRefreshRequest {
        op: "inventory.refresh".into(),
        harness_id: None,
    })
}

pub(super) async fn spawn_ended_reader(shared: Arc<Shared>) {
    use crate::common::bounded_command::{isolate_process_group, stop_process_group};
    let mut command = Command::new("/usr/bin/true");
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    isolate_process_group(&mut command);
    let mut child = command.spawn().unwrap();
    spawn_reader(shared, BufReader::new(child.stdout.take().unwrap()));
    let exited = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    if exited.is_err() {
        stop_process_group(&mut child);
    }
    assert!(exited
        .expect("EOF fixture child must exit within two seconds")
        .success());
}

async fn ended_epoch() -> (Arc<HarnessHostBridge>, Arc<RecordingObserver>) {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-before-exit", 1);
    spawn_ended_reader(shared.clone()).await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while observer.disconnects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    (Arc::new(HarnessHostBridge { shared }), observer)
}

#[tokio::test]
async fn epoch_recovery_eof_has_no_live_sessions() {
    let (bridge, _) = ended_epoch().await;
    assert!(bridge.current_session_ids().is_empty());
    assert!(!bridge.transport_healthy());
}

#[tokio::test]
async fn epoch_recovery_eof_refuses_new_requests_without_waiting() {
    let (bridge, _) = ended_epoch().await;
    let result = tokio::time::timeout(
        Duration::from_millis(200),
        bridge.request(inventory_request()),
    )
    .await
    .expect("a ended process must refuse admission instead of waiting for a reply");
    assert!(result.is_err());
    assert!(bridge.shared.pending.lock().unwrap().is_empty());
}

#[tokio::test]
async fn epoch_recovery_fault_settles_pending_before_observer_notification() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    let (sender, receiver) = oneshot::channel();
    shared
        .pending
        .lock()
        .unwrap()
        .insert("pending".into(), sender);
    shared.observe_binding_generation("session-before-fault", 1);
    assert!(!shared.fail_epoch("unattributable_frame"));
    let outcome = tokio::time::timeout(Duration::from_millis(200), receiver)
        .await
        .expect("terminal epoch must settle every pending request immediately")
        .unwrap();
    assert!(outcome.is_err());
    assert!(shared.current_session_ids().is_empty());
    assert_eq!(observer.epoch_failures.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn epoch_recovery_concurrent_admission_replaces_ended_process_once() {
    let (old_bridge, _) = ended_epoch().await;
    let temp = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temp.path().join("artifacts"),
        None,
        "development".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "epoch-test-user".into(),
        bridge: old_bridge.clone(),
    };
    let first = runtime.clone();
    let second = runtime.clone();
    let (first, second) = tokio::join!(
        tokio::task::spawn_blocking(move || first.bridge("epoch-test-user")),
        tokio::task::spawn_blocking(move || second.bridge("epoch-test-user")),
    );
    let first = first.unwrap().unwrap();
    let second = second.unwrap().unwrap();
    let replaced = !Arc::ptr_eq(&first, &old_bridge);
    let same_replacement = Arc::ptr_eq(&first, &second);
    runtime.shutdown();
    assert!(
        replaced,
        "runtime must replace a process that has reached EOF"
    );
    assert!(
        same_replacement,
        "concurrent callers must share one replacement"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn epoch_recovery_waits_for_old_disconnect_cleanup_before_replacement() {
    let observer = Arc::new(RecordingObserver::default());
    observer.block_disconnect.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    spawn_ended_reader(shared.clone()).await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while observer.disconnects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("old reader must reach disconnect cleanup within two seconds");
    let temp = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temp.path().join("artifacts"),
        None,
        "development".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "cleanup-user".into(),
        bridge: Arc::new(HarnessHostBridge { shared }),
    };
    let owner = runtime.clone();
    let mut replacement = tokio::task::spawn_blocking(move || owner.bridge("cleanup-user"));
    let premature = tokio::time::timeout(Duration::from_secs(1), &mut replacement).await;
    *observer.disconnect_release.0.lock().unwrap() = true;
    observer.disconnect_release.1.notify_all();
    let returned_early = premature.is_ok();
    match premature {
        Ok(result) => {
            result.unwrap().unwrap();
        }
        Err(_) => {
            replacement.await.unwrap().unwrap();
        }
    }
    runtime.shutdown();
    assert!(
        !returned_early,
        "old cleanup must finish before a new process owns artifact streams"
    );
}

#[tokio::test]
async fn epoch_recovery_queue_overload_keeps_live_process_and_sessions() {
    let writer = Arc::new(HostWriter::detached(WRITER_LIMITS));
    for _ in 0..NORMAL_QUEUE_CAPACITY {
        assert_eq!(
            writer.normal(OutboundFrame {
                line: "{}\n".into(),
                label: "test.capacity",
            }),
            WriteAcceptance::Accepted
        );
    }
    assert_eq!(
        writer.normal(OutboundFrame {
            line: "{}\n".into(),
            label: "test.overload",
        }),
        WriteAcceptance::Rejected
    );
    let shared = shared_with_writer(Arc::new(RecordingObserver::default()), writer);
    shared.observe_binding_generation("live-session", 1);
    let old = Arc::new(HarnessHostBridge { shared });
    let temp = tempfile::tempdir().unwrap();
    let runtime = HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temp.path().join("artifacts"),
        None,
        "development".into(),
    );
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "busy-user".into(),
        bridge: old.clone(),
    };
    let retained_ids = old.current_session_ids();
    let current = runtime.bridge("busy-user").unwrap();
    let retained = Arc::ptr_eq(&old, &current);
    let pressured = runtime
        .request_if_running("busy-user", inventory_request())
        .await
        .unwrap();
    runtime.shutdown();
    assert_eq!(retained_ids, vec!["live-session"]);
    assert!(retained, "queue pressure must not kill a live process");
    assert!(
        matches!(pressured, Some(Err(_))),
        "live overload is a request refusal, not native absence"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn epoch_recovery_cleanup_timeout_retains_same_ended_owner() {
    let observer = Arc::new(RecordingObserver::default());
    observer.block_disconnect.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    spawn_ended_reader(shared.clone()).await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while observer.disconnects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    let old = Arc::new(HarnessHostBridge { shared });
    let temp = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        temp.path().join("artifacts"),
        None,
        "development".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "blocked-user".into(),
        bridge: old.clone(),
    };
    let owner = runtime.clone();
    let failed_closed = tokio::task::spawn_blocking(move || owner.bridge("blocked-user"))
        .await
        .unwrap()
        .is_err();
    let retained = matches!(&*runtime.state.lock().unwrap(),
        RuntimeState::Running { bridge, .. } if Arc::ptr_eq(bridge, &old));
    *observer.disconnect_release.0.lock().unwrap() = true;
    observer.disconnect_release.1.notify_all();
    runtime.shutdown();
    assert!(
        failed_closed,
        "a blocked cleanup must refuse replacement within its bound"
    );
    assert!(
        retained,
        "retry must retain the old cleanup fence instead of bypassing it"
    );
}
