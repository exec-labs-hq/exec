//! Persistence and ownership stay truthful after the finite native close budget.
use super::close_failed_tests::{achieved, alerts};
use super::test_support::{add_queued_run, NOW};
use exec_domain::loops::{
    failure::{PauseCode, PauseFacts},
    verdict::Verdict,
};
use exec_domain::sessions::{fake_effects::FakeEffects, service::SessionService};
use exec_domain::store::{loops::ReportRequest, Store};
use std::sync::Arc;

#[test]
fn notification_write_failure_retries_persistence_without_a_sixth_native_close() {
    let world = achieved();
    for _ in 0..4 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    world.store.lock_connection().unwrap().execute_batch(
        "CREATE TRIGGER fail_close_fact BEFORE INSERT ON notifications WHEN NEW.reason_code='close_failed'
         BEGIN SELECT RAISE(ABORT,'fixture close fact failure'); END;"
    ).unwrap();
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(world.effects.count("close_conversation"), 5);
    assert_eq!(alerts(&world), 0);
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_close_fact")
        .unwrap();
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(world.effects.count("close_conversation"), 5);
    assert_eq!(alerts(&world), 1);
    let page = world
        .store
        .loop_run_page("user-1", "loop-1", "run-1", NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        page.events
            .iter()
            .filter(|event| event.code.as_deref() == Some("close_failed"))
            .count(),
        1
    );
}

#[test]
fn reopened_saved_state_gets_one_fresh_five_attempt_recovery_budget() {
    let world = achieved();
    for _ in 0..8 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    let home = tempfile::tempdir().unwrap();
    let database = home.path().join("recovery.sqlite");
    world
        .store
        .lock_connection()
        .unwrap()
        .execute("VACUUM INTO ?1", [database.to_str().unwrap()])
        .unwrap();
    let store = Arc::new(Store::open(&database).unwrap());
    let effects = Arc::new(FakeEffects::new(store.clone(), NOW));
    effects.fail(
        "close_conversation",
        PauseCode::CloseFailed,
        "fixture recovery failure",
    );
    let restart = SessionService::new(store.clone(), effects.clone());
    for _ in 0..8 {
        assert!(restart.run_stops_checked().is_err());
    }
    assert_eq!(effects.count("close_conversation"), 5);
    let facts: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM notifications WHERE reason_code='close_failed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        facts, 1,
        "restart does not manufacture another cleanup fact"
    );
    assert!(store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
}

#[test]
fn tombstoned_cleanup_is_owned_and_resolves_only_after_its_exact_request_closes() {
    let world = achieved();
    for _ in 0..5 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    world
        .store
        .soft_delete_repository("user-1", "repo-1")
        .unwrap();
    let conditions = world.store.open_run_conditions("user-1").unwrap();
    assert_eq!(
        conditions
            .iter()
            .filter(|row| row
                .pause
                .as_ref()
                .is_some_and(|pause| pause.code == PauseCode::CloseFailed))
            .count(),
        1
    );
    assert!(world
        .store
        .open_run_conditions("foreign")
        .unwrap()
        .is_empty());
    assert!(world
        .store
        .pending_owned_conversation_stop(
            "user-1",
            &world.run_text("run-1", "parent_conversation_id")
        )
        .unwrap());
    *world.effects.fail_at.lock().unwrap() = None;
    let restart = SessionService::new(world.store.clone(), world.effects.clone());
    assert!(restart.run_stops_checked().unwrap());
    assert!(world
        .store
        .open_run_conditions("user-1")
        .unwrap()
        .is_empty());
    world
        .store
        .reconcile_notifications("user-1", "", "loops", &[], NOW)
        .unwrap();
    let resolved: bool = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT resolved_at_ms IS NOT NULL FROM notifications WHERE reason_code='close_failed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(resolved);
}

#[test]
fn an_exhausted_stop_cannot_prevent_a_later_owned_stop_from_closing() {
    let world = achieved();
    for _ in 0..5 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    *world.effects.fail_at.lock().unwrap() = None;
    add_queued_run(&world.store, 2);
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    world
        .store
        .report_loop_run(&ReportRequest {
            user_id: "user-1",
            run_id: "run-2",
            status: Verdict::Achieved,
            summary: "Second result.",
            report: None,
            now_ms: NOW,
            home: None,
        })
        .unwrap();
    world.engine.pass();
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(world.effects.count("close_conversation"), 6);
    assert!(world
        .store
        .start_request("loop-run:run-2:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
}

#[test]
fn private_budget_is_hidden_before_page_limit_and_survives_bounded_event_retention() {
    let world = achieved();
    // A genuine pre-existing pause keeps its original cause while cleanup fails.
    world.store.lock_connection().unwrap().execute(
        "UPDATE runs SET pause_code='blocked',pause_summary='Original question' WHERE id='run-1'",[],
    ).unwrap();
    for _ in 0..5 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    for _ in 0..250 {
        world
            .store
            .pause_pursuit(
                "user-1",
                "run-1",
                PauseCode::AgentError,
                &PauseFacts::default(),
                None,
                NOW,
            )
            .unwrap();
    }
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(
        world.effects.count("close_conversation"),
        5,
        "retention cannot reopen a spent budget"
    );
    let page = world
        .store
        .loop_run_page("user-1", "loop-1", "run-1", NOW)
        .unwrap()
        .unwrap();
    assert!(page
        .events
        .iter()
        .all(|event| event.kind != "private_close_budget"));
    assert_eq!(
        page.events
            .iter()
            .filter(|event| event.code.as_deref() == Some("close_failed"))
            .count(),
        1
    );
    assert_eq!(
        page.pause.unwrap().code,
        "blocked",
        "cleanup preserves the original pause"
    );
    let counts:(i64,i64)=world.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*),SUM(kind='private_close_budget') FROM loop_run_events WHERE run_id='run-1'",[],|row|Ok((row.get(0)?,row.get(1)?)),
    ).unwrap();
    assert_eq!(counts, (200, 1));
}
