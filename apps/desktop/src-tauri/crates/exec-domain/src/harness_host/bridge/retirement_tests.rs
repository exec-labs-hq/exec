//! A Host epoch is unleased only when every owner of work is provably absent.
use super::*;

fn bridge() -> Arc<HarnessHostBridge> {
    scripted_test_support::scripted_response_bridge(Vec::new()).0
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_fresh_epoch_with_no_work_is_unleased() {
    assert!(bridge().is_unleased());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_kind_of_work_leases_the_epoch() {
    let bridge = bridge();
    let shared = &bridge.shared;
    shared
        .binding_generations
        .lock()
        .unwrap()
        .insert("chat".into(), 1);
    assert!(!bridge.is_unleased(), "an attached binding");
    shared.binding_generations.lock().unwrap().clear();
    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("chat".into());
    assert!(!bridge.is_unleased(), "a quarantined binding");
    shared.quarantined_sessions.lock().unwrap().clear();
    shared
        .active_turns
        .lock()
        .unwrap()
        .insert("chat".into(), "turn".into());
    assert!(!bridge.is_unleased(), "an active turn");
    shared.active_turns.lock().unwrap().clear();
    let (sender, _receiver) = oneshot::channel();
    shared
        .pending
        .lock()
        .unwrap()
        .insert("request".into(), sender);
    assert!(!bridge.is_unleased(), "an in-flight request");
    shared.pending.lock().unwrap().clear();
    assert!(bridge.is_unleased());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_terminal_epoch_is_never_reported_unleased() {
    let bridge = bridge();
    bridge.shared.terminal.store(true, Ordering::Release);
    assert!(!bridge.is_unleased());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_admitted_content_callback_leases_the_epoch_until_it_finishes() {
    let bridge = bridge();
    bridge.shared.content_worker.set_outstanding_for_test(1);
    assert!(!bridge.is_unleased());
    bridge.shared.content_worker.set_outstanding_for_test(0);
    assert!(bridge.is_unleased());
}
