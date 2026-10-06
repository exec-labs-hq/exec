//! Project stops must finish native child cleanup before claiming terminal success.
use super::test_support::{add_queued_run, world, World};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::pty::PtyManager;
use exec_domain::store::orchestration::ControlRunRequest;
fn running_root() -> (World, String, String) {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    let conversation = world.run_text(&run, "parent_conversation_id");
    let thread = world.run_text(&run, "thread_id");
    let root = world
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: &thread,
            conversation_id: &conversation,
            objective: "fixture",
            now_ms: 1000,
        })
        .unwrap();
    (world, root.worker_id, conversation)
}
#[tokio::test]
async fn a_tombstoned_managed_worker_closes_before_its_attempt_settles() {
    let (world, worker, conversation) = running_root();
    let home = tempfile::tempdir().unwrap();
    let runtime = std::sync::Arc::new(HarnessHostRuntime::new(
        world.store.clone(),
        home.path().into(),
        None,
        "test".into(),
    ));
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    exec_domain::orchestration::stop_worker(
        world.events.as_ref(),
        runtime,
        world.store.clone(),
        PtyManager::new(),
        "user-1".into(),
        worker.clone(),
    )
    .await
    .unwrap();
    let scope = world
        .store
        .worker_scope("user-1", &worker)
        .unwrap()
        .unwrap();
    assert_eq!(scope.attempt_state, "stopped");
    assert!(world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state='closed' AND deleted_at IS NOT NULL FROM conversations WHERE id=?1",
            [&conversation],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}
#[tokio::test]
async fn a_refused_native_cleanup_keeps_the_worker_attempt_live_for_retry() {
    let (world, worker, conversation) = running_root();
    let home = tempfile::tempdir().unwrap();
    let runtime = std::sync::Arc::new(HarnessHostRuntime::new(
        world.store.clone(),
        home.path().into(),
        None,
        "test".into(),
    ));
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    world.store.lock_connection().unwrap().execute_batch("UPDATE agent_start_requests SET closed_at_ms=1000;UPDATE orchestration_stop_operations SET state='completed';").unwrap();
    assert!(exec_domain::orchestration::stop_worker(
        world.events.as_ref(),
        runtime,
        world.store.clone(),
        PtyManager::new(),
        "user-1".into(),
        worker.clone()
    )
    .await
    .is_err());
    assert_eq!(
        world
            .store
            .worker_scope("user-1", &worker)
            .unwrap()
            .unwrap()
            .attempt_state,
        "running"
    );
    assert!(!world
        .store
        .pending_owned_conversation_stop("foreign", &conversation)
        .unwrap());
}
