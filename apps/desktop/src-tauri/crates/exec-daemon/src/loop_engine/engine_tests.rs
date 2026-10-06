//! Claiming, starting, binding, retrying, and failing a Run's start.

use exec_domain::loops::failure::PauseCode;

use super::test_support::{add_queued_run, world, NOW};

#[test]
fn a_queued_run_is_claimed_started_by_a_worker_and_bound() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    assert_eq!(
        world.run_text(&run, "phase||'|'||start_attempt"),
        "preparing|1"
    );
    let request = world
        .store
        .start_request(&format!("loop-run:{run}:1"))
        .unwrap()
        .expect("submitted once");
    assert_eq!(request.user_id, "user-1");
    assert!(
        world.sessions.run_one_start(),
        "a session worker finishes the start"
    );
    world.engine.pass();
    assert_eq!(world.run_text(&run, "phase"), "running");
    let bound = world.run_text(&run, "thread_id||'|'||parent_conversation_id");
    let request = world
        .store
        .start_request(&format!("loop-run:{run}:1"))
        .unwrap()
        .unwrap();
    assert_eq!(
        bound,
        format!("{}|{}", request.thread_id, request.conversation_id)
    );
    assert_eq!(
        world.run_text(&run, "COALESCE(started_at_ms,0)"),
        NOW.to_string()
    );
    let job: String = world
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT state FROM run_jobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(job, "succeeded");
    assert!(world
        .events
        .0
        .lock()
        .unwrap()
        .iter()
        .any(|event| event.contains("loop-run-changed")));
}

#[test]
fn a_pass_repeated_after_a_crash_submits_nothing_twice() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world.engine.pass();
    world.engine.pass();
    let count: i64 = world
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM agent_start_requests", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
    assert_eq!(world.run_text(&run, "phase"), "preparing");
}

#[test]
fn a_claim_that_lost_its_submit_in_a_crash_is_submitted_by_the_next_pass() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    // The claim committed, and the process died before the request was written.
    world
        .store
        .claim_run_job("user-1", "loop-engine", NOW)
        .unwrap()
        .unwrap();
    assert!(world
        .store
        .start_request(&format!("loop-run:{run}:1"))
        .unwrap()
        .is_none());
    world.engine.bind();
    assert!(world
        .store
        .start_request(&format!("loop-run:{run}:1"))
        .unwrap()
        .is_some());
}

#[test]
fn only_three_starts_are_prepared_at_once() {
    let world = world();
    for number in 1..=5 {
        add_queued_run(&world.store, number);
    }
    for _ in 0..4 {
        world.engine.pass();
    }
    let preparing: i64 = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE phase='preparing'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(preparing, 3);
}

#[test]
fn a_start_that_cannot_succeed_pauses_the_pursuit_with_the_reason() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.effects.fail(
        "requirements",
        PauseCode::AgentUnavailable,
        "codex is turned off",
    );
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    assert_eq!(
        world.run_text(&run, "phase||'|'||outcome||'|'||pause_code"),
        "settled|failed|agent_unavailable"
    );
    assert!(
        world.run_text(&run, "pause_summary").contains("Codex"),
        "the agent is named as a person knows it"
    );
    let notified: String = world
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT kind FROM notifications", [], |row| row.get(0))
        .unwrap();
    assert_eq!(notified, "loops.run.failed");
}

#[test]
fn a_start_that_may_work_later_is_retried_with_a_new_key_then_gives_up() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world
        .effects
        .fail("resolve_base", PauseCode::NetworkUnavailable, "dns");
    for attempt in 1..=3_i64 {
        world.engine.pass();
        assert!(world.sessions.run_one_start(), "attempt {attempt}");
        world.engine.pass();
        if attempt < 3 {
            assert_eq!(
                world.run_text(&run, "phase||'|'||start_attempt"),
                format!("queued|{}", attempt + 1)
            );
            world.advance(61_000);
        }
    }
    assert_eq!(
        world.run_text(&run, "phase||'|'||pause_code"),
        "settled|network_unavailable"
    );
    let keys: i64 = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(DISTINCT idempotency_key) FROM agent_start_requests",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(keys, 3, "each attempt is its own start");
    assert_eq!(
        world
            .store
            .lock_connection()
            .unwrap()
            .query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM loop_run_events WHERE kind='retry'",
                [],
                |row| row.get(0)
            )
            .unwrap(),
        2
    );
}

#[test]
fn a_retry_waits_for_its_delay_before_starting_again() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world
        .effects
        .fail("resolve_base", PauseCode::NetworkUnavailable, "dns");
    world.engine.pass();
    world.sessions.run_one_start();
    world.engine.pass();
    world.advance(5_000);
    world.engine.pass();
    assert_eq!(
        world.run_text(&run, "phase"),
        "queued",
        "15 seconds have not passed"
    );
    world.advance(11_000);
    world.engine.pass();
    assert_eq!(world.run_text(&run, "phase"), "preparing");
}

#[test]
fn too_many_open_starts_defer_the_run_instead_of_failing_it() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    for index in 0..3 {
        world
            .store
            .lock_connection()
            .unwrap()
            .execute_batch(&format!(
                "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,
                   thread_id,conversation_id,state,lease_epoch,deadline_at_ms,tags,created_at_ms,updated_at_ms)
                 VALUES('other-{index}','user-1','repo-1','{{}}','{}','t{index}','c{index}','accepted',0,{},'[]',1,1);",
                "a".repeat(64),
                NOW + 1_000_000
            ))
            .unwrap();
    }
    world.engine.pass();
    assert_eq!(
        world.run_text(&run, "phase||'|'||start_attempt"),
        "queued|1",
        "deferred, and the same attempt"
    );
}

#[test]
fn a_start_stopped_by_the_person_does_not_resurrect_the_run() {
    let world = world();
    let (_, run) = add_queued_run(&world.store, 1);
    world.engine.pass();
    world
        .store
        .pause_pursuit(
            "user-1",
            &run,
            PauseCode::ExecRestarted,
            &Default::default(),
            None,
            NOW,
        )
        .unwrap();
    world.sessions.run_one_start();
    world.engine.pass();
    assert_eq!(world.run_text(&run, "phase"), "settled");
}
