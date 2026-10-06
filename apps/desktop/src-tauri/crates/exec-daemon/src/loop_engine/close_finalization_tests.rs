//! A successful close retries only durable finalization, including the fifth try.
use super::close_failed_tests::{achieved, alerts};

fn finalize_after_fifth(trigger: &str, name: &str) {
    let world = achieved();
    for _ in 0..4 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    *world.effects.fail_at.lock().unwrap() = None;
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(trigger)
        .unwrap();
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(world.effects.count("close_conversation"), 5);
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
    assert_eq!(
        alerts(&world),
        0,
        "a genuinely successful native close is not close_failed"
    );
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!("DROP TRIGGER {name}"))
        .unwrap();
    assert!(
        world.sessions.run_stops_checked().unwrap(),
        "only the durable finalization retries"
    );
    assert_eq!(
        world.effects.count("close_conversation"),
        5,
        "success never reopens the native IO budget"
    );
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    assert_eq!(alerts(&world), 0);
}

#[test]
fn fifth_success_then_conversation_write_failure_retries_only_finalization() {
    finalize_after_fifth(
        "CREATE TRIGGER fail_binding BEFORE UPDATE OF state ON conversations
         WHEN NEW.state='closed' BEGIN SELECT RAISE(ABORT,'fixture binding failure'); END;",
        "fail_binding",
    );
}

#[test]
fn fifth_success_then_capability_write_failure_retries_only_finalization() {
    finalize_after_fifth(
        "CREATE TRIGGER fail_revoke BEFORE UPDATE OF revoked_at_ms ON mcp_conversation_capabilities
      BEGIN SELECT RAISE(ABORT,'fixture revoke failure'); END;",
        "fail_revoke",
    );
}

#[test]
fn fifth_success_then_closed_intent_write_failure_retries_only_finalization() {
    finalize_after_fifth(
        "CREATE TRIGGER fail_closed BEFORE UPDATE OF closed_at_ms ON agent_start_requests
      WHEN NEW.closed_at_ms IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture closed failure'); END;",
        "fail_closed",
    );
}

#[test]
fn fifth_success_then_confirmation_write_failure_keeps_a_bounded_live_acknowledgement() {
    finalize_after_fifth(
        "CREATE TRIGGER fail_confirmation BEFORE UPDATE OF text ON loop_run_events
      WHEN NEW.kind='private_close_budget' AND NEW.text LIKE '%:confirmed'
      BEGIN SELECT RAISE(ABORT,'fixture confirmation failure'); END;",
        "fail_confirmation",
    );
}

#[test]
fn reopened_confirmed_native_acknowledgement_finishes_without_more_native_io() {
    use exec_domain::sessions::{fake_effects::FakeEffects, service::SessionService};
    use exec_domain::store::Store;
    use std::sync::Arc;
    let world = achieved();
    *world.effects.fail_at.lock().unwrap() = None;
    world.store.lock_connection().unwrap().execute_batch(
        "CREATE TRIGGER fail_closed BEFORE UPDATE OF closed_at_ms ON agent_start_requests
         WHEN NEW.closed_at_ms IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture closed failure'); END;"
    ).unwrap();
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(world.effects.count("close_conversation"), 1);
    world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_closed")
        .unwrap();
    let home = tempfile::tempdir().unwrap();
    let database = home.path().join("confirmed.sqlite");
    world
        .store
        .lock_connection()
        .unwrap()
        .execute("VACUUM INTO ?1", [database.to_str().unwrap()])
        .unwrap();
    let store = Arc::new(Store::open(&database).unwrap());
    let effects = Arc::new(FakeEffects::new(store.clone(), super::test_support::NOW));
    effects.fail(
        "close_conversation",
        exec_domain::loops::failure::PauseCode::CloseFailed,
        "must not call native IO again",
    );
    let restart = SessionService::new(store.clone(), effects.clone());
    assert!(restart.run_stops_checked().unwrap());
    assert_eq!(effects.count("close_conversation"), 0);
    assert!(store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
}

#[test]
fn conversation_state_is_not_native_close_confirmation() {
    let world = achieved();
    let conversation = world.run_text("run-1", "parent_conversation_id");
    world
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='closed' WHERE id=?1",
            [conversation],
        )
        .unwrap();
    for _ in 0..6 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    assert_eq!(world.effects.count("close_conversation"), 5);
    assert_eq!(alerts(&world), 1);
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
}

#[test]
fn malformed_private_confirmation_never_closes_an_intent_or_calls_native_io() {
    for marker in [
        "5junk:confirmed",
        "0:confirmed",
        "6:confirmed",
        "5:confirmed:confirmed",
        "01",
        "+1",
        "5.0",
        "garbage",
    ] {
        let world = achieved();
        assert!(world.sessions.run_stops_checked().is_err());
        world
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE loop_run_events SET text=?1 WHERE kind='private_close_budget'",
                [marker],
            )
            .unwrap();
        assert!(
            world.sessions.run_stops_checked().is_err(),
            "malformed marker {marker}"
        );
        assert_eq!(world.effects.count("close_conversation"), 1, "{marker}");
        assert!(
            world
                .store
                .start_request("loop-run:run-1:1")
                .unwrap()
                .unwrap()
                .closed_at_ms
                .is_none(),
            "{marker}"
        );
        assert_eq!(alerts(&world), 0, "{marker}");
    }
}
