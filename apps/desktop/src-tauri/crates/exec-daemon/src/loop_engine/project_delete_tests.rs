//! Project deletion atomically cancels queued starts and durably stops live sessions.
use super::test_support::{add_queued_run, world, World, NOW};
use exec_domain::loops::failure::PauseCode;
use exec_domain::store::sessions::StopTarget;
fn running() -> (World, String, String) {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    let conversation = world.run_text(&run, "parent_conversation_id");
    (world, run, conversation)
}
#[test]
fn deleting_a_project_cancels_queued_runs_and_jobs_without_admitting_an_agent() {
    let world = world();
    let (lp, run) = add_queued_run(&world.store, 1);
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    assert_eq!(
        world.run_text(&run, "phase||'|'||COALESCE(outcome,'none')"),
        "settled|stopped"
    );
    let connection = world.store.lock_connection().unwrap();
    assert_eq!(
        connection
            .query_row("SELECT state FROM run_jobs WHERE run_id=?1", [&run], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
        "cancelled"
    );
    assert!(connection
        .query_row(
            "SELECT archived_at_ms IS NOT NULL AND next_due_at_ms IS NULL FROM loops WHERE id=?1",
            [&lp],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    drop(connection);
    assert!(!world.sessions.run_one_start());
    assert_eq!(world.effects.count("spawn_session"), 0);
}
#[test]
fn deleting_a_project_fences_an_already_accepted_preparing_start() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    let key = format!("loop-run:{run}:1");
    let before = world.store.start_request(&key).unwrap().unwrap();
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    let after = world.store.start_request(&key).unwrap().unwrap();
    assert!(after.stop_requested_at_ms.is_some());
    assert!(after.lease_epoch > before.lease_epoch);
    assert!(world.store.run_launch("user-1", &run).unwrap().is_none());
    assert!(!world.sessions.run_one_start());
    assert_eq!(world.effects.count("spawn_session"), 0);
}
#[test]
fn an_already_claimed_run_cannot_read_a_launch_after_the_loop_was_archived() {
    let world = world();
    let (lp, run) = add_queued_run(&world.store, 1);
    let _ = world
        .store
        .claim_run_job("user-1", "loop-engine", NOW)
        .unwrap()
        .unwrap();
    assert!(world.store.run_launch("user-1", &run).unwrap().is_some());
    let loop_record = world
        .store
        .loop_detail("user-1", &lp, None, 20)
        .unwrap()
        .unwrap();
    world
        .store
        .archive_loop("user-1", &lp, loop_record.loop_record.version, NOW)
        .unwrap();
    assert!(world.store.run_launch("user-1", &run).unwrap().is_none());
}
#[test]
fn deleting_a_project_records_and_executes_a_bound_running_stop() {
    let (world, run, conversation) = running();
    let key = format!("loop-run:{run}:1");
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    let request = world.store.start_request(&key).unwrap().unwrap();
    assert!(request.stop_requested_at_ms.is_some());
    assert!(world.sessions.run_stops());
    assert_eq!(world.effects.count("close_conversation"), 1);
    assert!(world
        .store
        .start_request(&key)
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    assert!(!world
        .effects
        .conversations
        .lock()
        .unwrap()
        .contains(&conversation));
}
#[test]
fn a_failed_native_close_keeps_the_durable_stop_pending_for_retry() {
    let (world, run, conversation) = running();
    let key = format!("loop-run:{run}:1");
    world
        .sessions
        .agent_stop("user-1", StopTarget::Conversation(&conversation))
        .unwrap();
    world.effects.fail(
        "close_conversation",
        PauseCode::CloseFailed,
        "fixture close failure",
    );
    assert!(world.sessions.run_stops_checked().is_err());
    assert!(world
        .store
        .start_request(&key)
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
    *world.effects.fail_at.lock().unwrap() = None;
    assert!(world.sessions.run_stops());
    assert!(world
        .store
        .start_request(&key)
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
}
#[tokio::test]
async fn a_tombstoned_owned_binding_can_be_closed_only_for_its_pending_stop() {
    use exec_domain::harness_host::runtime::{
        close_conversation_for_durable_stop, HarnessHostRuntime,
    };
    let (world, _, conversation) = running();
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
    assert!(world
        .store
        .conversation_binding("user-1", &conversation)
        .unwrap()
        .is_none());
    assert!(close_conversation_for_durable_stop(
        runtime.clone(),
        "user-1".into(),
        conversation.clone()
    )
    .await
    .is_ok());
    assert!(world
        .store
        .pending_owned_conversation_stop("user-1", &conversation)
        .unwrap());
    assert!(!world
        .store
        .pending_owned_conversation_stop("foreign", &conversation)
        .unwrap());
    assert!(world
        .store
        .complete_owned_conversation_stop("foreign", &conversation, NOW)
        .is_err());
    let connection = world.store.lock_connection().unwrap();
    assert!(connection
        .query_row(
            "SELECT state='closed' AND deleted_at IS NOT NULL FROM conversations WHERE id=?1",
            [&conversation],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}
#[test]
fn deletion_durably_stops_the_generation_of_a_live_control_worker() {
    use exec_domain::store::orchestration::ControlRunRequest;
    let (world, run, conversation) = running();
    let thread = world.run_text(&run, "thread_id");
    let root = world
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: &thread,
            conversation_id: &conversation,
            objective: "fixture control",
            now_ms: NOW,
        })
        .unwrap();
    assert_eq!(root.run_id, run);
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    let pending = world.store.pending_stop_operations().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].targets.len(), 1);
    assert_eq!(
        (
            &pending[0].targets[0].worker_id,
            pending[0].targets[0].generation
        ),
        (&root.worker_id, root.generation)
    );
}
#[test]
fn a_foreign_project_delete_rolls_back_every_cancellation() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    assert!(world
        .store
        .soft_delete_repository("foreign", "repo-1")
        .is_err());
    assert_eq!(world.run_text(&run, "phase"), "queued");
    assert!(world
        .store
        .claim_run_job("user-1", "loop-engine", NOW)
        .unwrap()
        .is_some());
    assert!(world.store.run_launch("user-1", &run).unwrap().is_some());
}
