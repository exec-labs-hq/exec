//! A full Host queues the worker; it never fails it and never loses its identity.

use super::super::tests::{item, setup, Harness, NOW};
use exec_domain::orchestration::service::DelegateRequest;

fn delegate(h: &Harness) -> String {
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("child", "Research")],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone()
}

/// `(attempt state, generation, worker state, live capabilities, error items)`.
fn facts(h: &Harness, worker: &str) -> (String, i64, String, i64, i64) {
    let db = h.store.lock_connection().unwrap();
    db.query_row(
        "SELECT a.state, a.generation, w.state,
           (SELECT COUNT(*) FROM mcp_conversation_capabilities c
             WHERE c.conversation_id = a.child_conversation_id AND c.revoked_at_ms IS NULL),
           (SELECT COUNT(*) FROM conversation_items i
             WHERE i.conversation_id = a.child_conversation_id AND i.kind = 'error')
         FROM orchestration_worker_attempts a JOIN orchestration_workers w ON w.id = a.worker_id
         WHERE w.id = ?1",
        [worker],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )
    .unwrap()
}

#[test]
fn a_host_that_fills_during_the_create_defers_the_same_worker_and_then_starts_it() {
    let h = setup();
    let worker = delegate(&h);
    *h.managed.host_full_prompts.lock().unwrap() = 1;
    // One tick launches, binds, hits the full Host, and takes the bind back.
    h.engine.tick(NOW + 1).unwrap();
    let (attempt, generation, state, live, errors) = facts(&h, &worker);
    assert_eq!(
        (attempt.as_str(), generation, state.as_str(), live, errors),
        ("admitting", 1, "starting", 0, 0),
        "deferred whole: not failed, no capability left, no error written"
    );
    assert!(h.managed.prompts.lock().unwrap().is_empty());

    for step in 2..5 {
        h.engine.tick(NOW + step).unwrap();
    }
    let (attempt, generation, state, live, errors) = facts(&h, &worker);
    assert_eq!(
        (attempt.as_str(), generation, state.as_str(), live, errors),
        ("running", 1, "active", 1, 0)
    );
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
}

#[test]
fn a_full_host_stops_the_bind_before_any_capability_is_minted() {
    let h = setup();
    let worker = delegate(&h);
    *h.managed.host_full.lock().unwrap() = true;
    for step in 1..5 {
        h.engine.tick(NOW + step).unwrap();
    }
    let db = h.store.lock_connection().unwrap();
    let minted: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities",
            [],
            |r| r.get(0),
        )
        .unwrap();
    drop(db);
    assert_eq!(minted, 0, "no token churn while the Host is full");
    assert_eq!(facts(&h, &worker).0, "admitting");

    *h.managed.host_full.lock().unwrap() = false;
    for step in 5..8 {
        h.engine.tick(NOW + step).unwrap();
    }
    assert_eq!(facts(&h, &worker).0, "running");
}
