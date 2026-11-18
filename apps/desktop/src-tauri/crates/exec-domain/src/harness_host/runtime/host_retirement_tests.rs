use super::*;
use crate::harness_host::protocol::HarnessRuntimeEventPayloadTaskStatus;
use std::sync::atomic::Ordering;

fn runtime() -> HarnessHostRuntime {
    HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        std::env::temp_dir().join(format!("exec-retire-{}", uuid::Uuid::new_v4())),
        None,
        "test".into(),
    )
}

fn running(runtime: &HarnessHostRuntime) -> Arc<HarnessHostBridge> {
    let (bridge, _) = crate::harness_host::bridge::scripted_response_bridge(Vec::new());
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user".into(),
        bridge: bridge.clone(),
    };
    bridge
}

fn vacant(runtime: &HarnessHostRuntime) -> bool {
    matches!(&*runtime.state.lock().unwrap(), RuntimeState::Vacant)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_host_with_no_work_and_no_recent_admission_is_retired() {
    let runtime = runtime();
    running(&runtime);
    assert!(runtime.retire_if_unleased(Duration::ZERO));
    assert!(vacant(&runtime));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_recent_admission_keeps_the_host() {
    let runtime = runtime();
    running(&runtime);
    runtime.note_admission();
    assert!(!runtime.retire_if_unleased(Duration::from_secs(300)));
    assert!(!vacant(&runtime));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bridge_work_keeps_the_host() {
    let runtime = runtime();
    let bridge = running(&runtime);
    bridge.start_turn_for_test("chat");
    assert!(!runtime.retire_if_unleased(Duration::ZERO));
    assert!(!vacant(&runtime));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_committed_child_task_keeps_the_host() {
    let runtime = runtime();
    running(&runtime);
    runtime.background_liveness.record_committed_task(
        "user",
        "chat",
        "child",
        HarnessRuntimeEventPayloadTaskStatus::Working,
    );
    assert!(!runtime.retire_if_unleased(Duration::ZERO));
    runtime.background_liveness.record_committed_task(
        "user",
        "chat",
        "child",
        HarnessRuntimeEventPayloadTaskStatus::Idle,
    );
    assert!(runtime.retire_if_unleased(Duration::ZERO));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_send_in_flight_keeps_the_host() {
    let runtime = runtime();
    running(&runtime);
    runtime
        .sends_in_flight
        .lock()
        .unwrap()
        .insert("chat".into());
    assert!(!runtime.retire_if_unleased(Duration::ZERO));
    assert!(!vacant(&runtime));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_running_means_nothing_to_retire() {
    let runtime = runtime();
    assert!(!runtime.retire_if_unleased(Duration::ZERO));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retirement_clears_the_epoch_for_a_fresh_start() {
    let runtime = runtime();
    running(&runtime);
    let before = runtime.health_supervisor_generation.load(Ordering::Acquire);
    assert!(runtime.retire_if_unleased(Duration::ZERO));
    assert!(runtime.health_supervisor_generation.load(Ordering::Acquire) > before);
    assert!(runtime.background_liveness.is_empty());
    assert!(vacant(&runtime));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn obtaining_the_host_restarts_the_quiet_period() {
    let runtime = runtime();
    running(&runtime);
    std::thread::sleep(Duration::from_millis(40));
    runtime.bridge("user").unwrap();
    assert!(!runtime.retire_if_unleased(Duration::from_millis(30)));
    assert!(!vacant(&runtime));
}

fn sample_scoped_ownership() -> ScopedSessionOwnership {
    ScopedSessionOwnership {
        user_id: "user".into(),
        owner_id: "doc-1".into(),
        harness_id: "claude_code".into(),
        kind: ScopedSessionKind::Document,
        pending_decisions: HashMap::new(),
        canvas: None,
    }
}

async fn wait_until_not_running(runtime: &HarnessHostRuntime) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while matches!(
            &*runtime.state.lock().unwrap(),
            RuntimeState::Running { .. }
        ) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("retirement must leave Running state promptly");
}

struct DisconnectHoldGuard(Arc<HarnessHostBridge>);
impl Drop for DisconnectHoldGuard {
    fn drop(&mut self) {
        self.0.release_disconnect_for_test();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mid_retirement_keeps_queries_truthful_and_serializes_fresh_boot() {
    let runtime = Arc::new(runtime());
    let old_bridge = running(&runtime);
    old_bridge.hold_disconnect_for_test();
    let _hold_guard = DisconnectHoldGuard(old_bridge.clone());

    let retiring_runtime = runtime.clone();
    let retiring =
        tokio::task::spawn_blocking(move || retiring_runtime.retire_if_unleased(Duration::ZERO));
    wait_until_not_running(&runtime).await;

    assert_eq!(
        runtime
            .current_session_ids("user")
            .expect("current_session_ids during retirement"),
        Vec::<String>::new()
    );
    assert_eq!(
        runtime
            .physical_session_ids("user")
            .expect("physical_session_ids during retirement"),
        Vec::<String>::new()
    );
    let if_running = runtime
        .request_if_running(
            "user",
            HarnessRequest::InventoryRefreshRequest(
                crate::harness_host::protocol::InventoryRefreshRequest {
                    op: "inventory.refresh".into(),
                    harness_id: None,
                },
            ),
        )
        .await
        .expect("request_if_running during retirement");
    assert!(if_running.is_none());

    let closing_runtime = runtime.clone();
    let close_waiter = tokio::spawn(async move {
        closing_runtime
            .request_session_close("user", "prior-session")
            .await
    });

    let boot_runtime = runtime.clone();
    let mut fresh_boot = tokio::task::spawn_blocking(move || boot_runtime.bridge("user"));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut fresh_boot)
            .await
            .is_err(),
        "fresh boot must wait for retiring host disconnect"
    );

    old_bridge.release_disconnect_for_test();
    assert!(retiring.await.unwrap());
    assert!(close_waiter
        .await
        .unwrap()
        .expect("close after retirement")
        .is_none());

    let fresh_bridge = fresh_boot.await.unwrap().expect("fresh host boot");
    assert!(!Arc::ptr_eq(&fresh_bridge, &old_bridge));
    runtime.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn runtime_work_toctou_prevents_retirement_and_mid_disconnect_work_survives() {
    let runtime = Arc::new(runtime());
    running(&runtime);

    // 1. Work admitted into `scoped_sessions` or `sends_in_flight` right before
    // `retire_if_unleased` acquires `state.lock()` must prevent retirement.
    let state_guard = runtime.state.lock().unwrap();
    let retiring_runtime = runtime.clone();
    let toctou_attempt =
        tokio::task::spawn_blocking(move || retiring_runtime.retire_if_unleased(Duration::ZERO));
    std::thread::sleep(Duration::from_millis(25));
    runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .insert("pre-lock-doc".into(), sample_scoped_ownership());
    drop(state_guard);

    assert!(
        !toctou_attempt.await.unwrap(),
        "scoped_sessions admitted before state.lock() must block retirement"
    );
    assert!(runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .remove("pre-lock-doc")
        .is_some());

    let state_guard = runtime.state.lock().unwrap();
    let retiring_runtime = runtime.clone();
    let send_toctou =
        tokio::task::spawn_blocking(move || retiring_runtime.retire_if_unleased(Duration::ZERO));
    std::thread::sleep(Duration::from_millis(25));
    runtime
        .sends_in_flight
        .lock()
        .unwrap()
        .insert("pre-lock-send".into());
    drop(state_guard);

    assert!(
        !send_toctou.await.unwrap(),
        "sends_in_flight admitted before state.lock() must block retirement"
    );
    runtime.sends_in_flight.lock().unwrap().clear();

    // 2. A `scoped_sessions` slot registered while `retire_if_unleased` is
    // mid-disconnect belongs to the next generation and must NOT be wiped.
    let old_bridge = running(&runtime);
    old_bridge.hold_disconnect_for_test();
    let _hold_guard = DisconnectHoldGuard(old_bridge.clone());
    let retiring_runtime = runtime.clone();
    let retiring =
        tokio::task::spawn_blocking(move || retiring_runtime.retire_if_unleased(Duration::ZERO));
    wait_until_not_running(&runtime).await;

    runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .insert("queued-next-gen-doc".into(), sample_scoped_ownership());

    old_bridge.release_disconnect_for_test();
    assert!(retiring.await.unwrap());
    assert!(
        runtime
            .scoped_sessions
            .lock()
            .unwrap()
            .contains_key("queued-next-gen-doc"),
        "retirement must not wipe scoped_sessions registered for the next generation"
    );
}
