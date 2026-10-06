//! Failed reads must reach one whole-pass counter; account filtering precedes paging.
use super::engine::ENGINE_ID;
use super::test_support::{add_queued_run, world};
use crate::lifecycle::{HealthFailure, HealthLane, HealthReporter};
use exec_domain::event_sink::EventSink;
use std::sync::Arc;

#[test]
fn database_read_failure_makes_the_whole_pass_unhealthy_after_three_passes() {
    let world = world();
    let reporter = HealthReporter::new(
        world.store.clone(),
        world.events.clone() as Arc<dyn EventSink>,
        world.effects.clone(),
    );
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TABLE run_jobs")
        .unwrap();
    for now in 1..=3 {
        let outcome = world.engine.pass_checked();
        assert!(
            outcome.is_err(),
            "a failed query cannot be a successful pass"
        );
        let health = reporter.record(
            HealthLane::Pass,
            outcome.map_err(|_| HealthFailure::Read),
            now,
        );
        assert_eq!(health.healthy, now < 3);
        assert_eq!(health.consecutive[HealthLane::Pass as usize], now as u8);
    }
    assert!(world
        .events
        .0
        .lock()
        .unwrap()
        .iter()
        .any(|event| event.contains("loop-engine-health") && event.contains("\"healthy\":false")));
}

#[test]
fn inactive_account_claims_cannot_hide_an_active_account_claim_behind_the_page_limit() {
    let world = world();
    for index in 0..51 {
        add_queued_run(&world.store, index);
    }
    let connection = world.store.lock_connection().unwrap();
    connection.execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('inactive','i@example.test',1,1);
      UPDATE runs SET user_id='inactive',phase='preparing';
      UPDATE run_jobs SET state='claimed',claimed_by='loop-engine',lease_until_ms=9999999999999;
      UPDATE runs SET user_id='user-1' WHERE id='run-50';").unwrap();
    drop(connection);
    let claimed = world
        .store
        .claimed_run_jobs_for_user("user-1", ENGINE_ID, 50)
        .unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].run.id, "run-50");
    world.engine.bind();
    assert!(world
        .store
        .start_request("loop-run:run-50:0")
        .unwrap()
        .is_some());
}

#[test]
fn inactive_accounts_cannot_hide_active_queued_work_behind_the_user_page() {
    let world = world();
    for index in 0..10 {
        let (loop_id, run_id) = add_queued_run(&world.store, index);
        if index < 9 {
            let user = format!("inactive-{index}");
            let connection = world.store.lock_connection().unwrap();
            connection
                .execute(
                    "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,1,1)",
                    (&user, format!("{user}@example.test")),
                )
                .unwrap();
            connection
                .execute("UPDATE loops SET user_id=?1 WHERE id=?2", (&user, &loop_id))
                .unwrap();
            connection
                .execute("UPDATE runs SET user_id=?1 WHERE id=?2", (&user, &run_id))
                .unwrap();
        }
    }
    let _ = world.engine.pass_checked();
    assert!(world
        .store
        .start_request("loop-run:run-9:1")
        .unwrap()
        .is_some());
}

#[test]
fn recovery_copy_uses_consumed_clean_exit_evidence_before_new_work_starts() {
    for (reason, expected) in [
        ("quit", "Exec was quit"),
        ("stopped unexpectedly", "Exec was stopped unexpectedly"),
    ] {
        let world = world();
        let (_, run) = add_queued_run(&world.store, 1);
        world.engine.pass();
        assert!(world.sessions.run_one_start());
        world.engine.pass();
        assert_eq!(world.run_text(&run, "phase"), "running");
        world.engine.recover_after_restart_with(reason).unwrap();
        let detail: String = world
            .store
            .lock_connection()
            .unwrap()
            .query_row("SELECT pause_detail FROM runs WHERE id=?1", [&run], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(detail.starts_with(expected), "{detail}");
        assert_eq!(world.run_text(&run, "phase"), "settled");
    }
}
