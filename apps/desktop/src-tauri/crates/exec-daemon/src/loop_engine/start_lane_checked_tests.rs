//! A failed Store claim cannot make a blocked start lane look idle and healthy.
use super::{
    start_lane,
    test_support::{add_queued_run, world},
    PASS_INTERVAL,
};
use crate::lifecycle::{HealthLane, HealthReporter};
use exec_domain::event_sink::EventSink;
use std::{sync::Arc, time::Duration};

#[test]
fn a_claim_write_failure_reaches_start_health_and_recovery_starts_the_same_work() {
    let world = world();
    add_queued_run(&world.store, 1);
    world.engine.pass();
    let reporter = HealthReporter::new(
        world.store.clone(),
        world.events.clone() as Arc<dyn EventSink>,
        world.effects.clone(),
    );
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_claim BEFORE UPDATE OF lease_epoch ON agent_start_requests
         BEGIN SELECT RAISE(ABORT,'fixture claim failure'); END;",
        )
        .unwrap();
    for now in 1..=3 {
        let result = start_lane::step(&world.sessions);
        assert!(result.is_err(), "a failed claim is not successful idle");
        let health = reporter.record(HealthLane::Start0, result.map(|_| ()), now);
        assert_eq!(health.healthy, now < 3);
        assert_eq!(health.consecutive[HealthLane::Start0 as usize], now as u8);
    }
    assert_eq!(world.effects.count("spawn_session"), 0);
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_claim")
        .unwrap();
    let result = start_lane::step(&world.sessions);
    assert_eq!(result.unwrap(), Duration::ZERO);
    assert_eq!(world.effects.count("spawn_session"), 1);
    assert!(reporter.record(HealthLane::Start0, Ok(()), 4).healthy);
    assert_eq!(start_lane::step(&world.sessions).unwrap(), PASS_INTERVAL);
}

#[test]
fn an_empty_queue_is_healthy_idle_but_a_failed_queue_query_is_not() {
    let world = world();
    assert_eq!(start_lane::step(&world.sessions).unwrap(), PASS_INTERVAL);
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TABLE agent_start_requests")
        .unwrap();
    assert!(start_lane::step(&world.sessions).is_err());
    assert_eq!(world.effects.count("spawn_session"), 0);
}
