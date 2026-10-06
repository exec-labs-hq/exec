//! Ending what is over: time limits, open sessions of settled Runs, restarts.

use super::test_support::{add_queued_run, world, NOW};

fn start_running(world: &super::test_support::World) -> (String, String) {
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world.sessions.run_one_start();
    world.engine.pass();
    let conversation = world.run_text(&run, "parent_conversation_id");
    (run, conversation)
}

#[test]
fn a_pursuit_out_of_time_is_paused_and_its_agent_stopped() {
    let world = world();
    let (run, conversation) = start_running(&world);
    world.advance(7_200_001);
    world.engine.pass();
    assert_eq!(
        world.run_text(&run, "phase||'|'||outcome||'|'||pause_code"),
        "settled|time_limit_exceeded|time_limit"
    );
    assert!(world.run_text(&run, "pause_summary").contains("2 hour"));
    let request = world
        .store
        .lock_connection()
        .unwrap()
        .query_row::<Option<i64>, _, _>(
            "SELECT stop_requested_at_ms FROM agent_start_requests WHERE conversation_id=?1",
            [&conversation],
            |row| row.get(0),
        )
        .unwrap();
    assert!(request.is_some(), "the agent is told to stop");
    let kind: String = world
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT kind FROM notifications", [], |row| row.get(0))
        .unwrap();
    assert_eq!(kind, "loops.run.time_limit");
}

#[test]
fn a_pursuit_that_ran_out_of_time_before_its_agent_started_stops_the_start() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world.advance(7_200_001);
    world.engine.pass();
    assert_eq!(world.run_text(&run, "pause_code"), "time_limit");
    let stopped: Option<i64> = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT stop_requested_at_ms FROM agent_start_requests",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(stopped.is_some());
}

#[test]
fn a_settled_run_with_an_open_session_is_closed_exactly_once() {
    let world = world();
    let (run, conversation) = start_running(&world);
    world
        .store
        .report_loop_run(&exec_domain::store::loops::ReportRequest {
            user_id: "user-1",
            run_id: &run,
            status: exec_domain::loops::verdict::Verdict::Achieved,
            summary: "Done.",
            report: None,
            now_ms: NOW,
            home: None,
        })
        .unwrap();
    world.engine.pass();
    assert!(
        world.sessions.run_stops(),
        "the stop lane closes the session"
    );
    assert_eq!(world.effects.count("close_conversation"), 1);
    world.engine.pass();
    world.sessions.run_stops();
    assert_eq!(
        world.effects.count("close_conversation"),
        1,
        "never closed twice"
    );
    let token = world.effects.token_for(&conversation);
    assert!(
        world
            .store
            .verify_conversation_capability(&token, NOW)
            .unwrap()
            .is_none(),
        "its capability is revoked"
    );
}

#[test]
fn a_restart_pauses_every_run_that_was_working_and_resumes_none() {
    let world = world();
    let (run, conversation) = start_running(&world);
    world.engine.recover_after_restart();
    assert_eq!(
        world.run_text(&run, "phase||'|'||pause_code"),
        "settled|exec_restarted"
    );
    let stopped: Option<i64> = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT stop_requested_at_ms FROM agent_start_requests WHERE conversation_id=?1",
            [&conversation],
            |row| row.get(0),
        )
        .unwrap();
    assert!(stopped.is_some());
    let phase_after = {
        world.engine.pass();
        world.run_text(&run, "phase")
    };
    assert_eq!(phase_after, "settled", "nothing starts it again");
}

#[test]
fn a_start_stuck_past_its_deadline_is_cancelled() {
    let world = world();
    add_queued_run(&world.store, 1);
    world.engine.pass();
    // The pursuit has time left, but the start's own deadline has passed with no worker.
    world
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE agent_start_requests SET deadline_at_ms=?1",
            [NOW - 1],
        )
        .unwrap();
    world.engine.pass();
    let stopped: Option<i64> = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT stop_requested_at_ms FROM agent_start_requests",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(stopped.is_some());
}
