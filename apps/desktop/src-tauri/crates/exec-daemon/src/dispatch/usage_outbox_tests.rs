//! The outbox hands out usage oldest-owner-first and only settles what the cloud decided.

use exec_domain::store::NewUsageEvent;
use exec_domain::VerifiedPrincipal;
use serde_json::json;
use tempfile::tempdir;

use super::{dispatch, supports};
use crate::dispatch::RequestContext;

fn context() -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: "user-1".into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "test".into(),
        control: None,
    }
}

fn event<'a>(id: &'a str, organization: Option<&'a str>, at: i64) -> NewUsageEvent<'a> {
    NewUsageEvent {
        id,
        request_id: id,
        user_id: "user-1",
        organization_id: organization,
        thread_id: None,
        realtime_session_id: None,
        capability: "realtime",
        path: "direct",
        provider: "openai",
        model_requested: "m",
        model_resolved: "m",
        status: "ok",
        cost_source: "",
        cost_accuracy: "unknown",
        cost_status: "unavailable",
        input_tokens: 1,
        output_tokens: 1,
        cached_read_tokens: 0,
        audio_input_tokens: 0,
        audio_output_tokens: 0,
        total_tokens: 2,
        audio_input_ms: 1000,
        audio_output_ms: 0,
        total_cost_usd: "0",
        now: at,
        synced_at: None,
    }
}

fn seeded() -> (crate::boot::Daemon, tempfile::TempDir) {
    let root = tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);",
        )
        .unwrap();
    for e in [
        event("a", Some("org-1"), 1),
        event("b", Some("org-2"), 2),
        event("c", Some("org-1"), 3),
    ] {
        daemon.services.store.record_usage_event(e).unwrap();
    }
    (daemon, root)
}

#[test]
fn the_outbox_names_exactly_its_two_operations() {
    assert!(supports("usage_outbox_next") && supports("usage_outbox_settle"));
    assert!(!supports("voice_realtime_record"));
}

#[test]
fn a_batch_belongs_to_one_organization_and_is_empty_when_nothing_waits() {
    let (daemon, _root) = seeded();
    let next = |limit: i64| {
        dispatch(
            &daemon.services,
            &context(),
            "usage_outbox_next",
            json!({ "limit": limit }),
        )
        .unwrap()
    };
    let first = next(100);
    assert_eq!(
        first["organization_id"], "org-1",
        "the oldest owner goes first"
    );
    let ids: Vec<_> = first["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["requestId"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, ["a", "c"], "org-2's event is not mixed in");

    // A caller cannot ask for an unbounded batch.
    assert_eq!(next(i64::MAX)["events"].as_array().unwrap().len(), 2);
    assert_eq!(
        next(0)["events"].as_array().unwrap().len(),
        1,
        "at least one"
    );
}

#[test]
fn settling_removes_events_and_only_the_named_ones() {
    let (daemon, _root) = seeded();
    let call = |name: &str, payload: serde_json::Value| {
        dispatch(&daemon.services, &context(), name, payload).unwrap()
    };
    call(
        "usage_outbox_settle",
        json!({ "outcome": "synced", "request_ids": ["a"] }),
    );
    call(
        "usage_outbox_settle",
        json!({ "outcome": "unsendable", "request_ids": ["b"], "reason": "invalid_request" }),
    );
    let rest = call("usage_outbox_next", json!({ "limit": 100 }));
    let ids: Vec<_> = rest["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["requestId"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c"], "synced and retired events never come back");
    call(
        "usage_outbox_settle",
        json!({ "outcome": "synced", "request_ids": ["c"] }),
    );
    assert!(call("usage_outbox_next", json!({ "limit": 100 })).is_null());
}

#[test]
fn a_settle_must_say_what_happened_and_nothing_else() {
    let (daemon, _root) = seeded();
    for bad in [
        json!({ "request_ids": ["a"] }),
        json!({ "outcome": "unsendable", "request_ids": ["a"] }),
        json!({ "outcome": "synced", "request_ids": ["a"], "user_id": "x" }),
        json!({ "outcome": "deleted", "request_ids": ["a"] }),
    ] {
        assert!(dispatch(&daemon.services, &context(), "usage_outbox_settle", bad).is_err());
    }
}

#[test]
fn a_replacement_account_cannot_read_or_settle_previous_usage() {
    let (daemon, _root) = seeded();
    let mut other = context();
    other.principal.user_id = "user-2".into();
    let foreign = dispatch(
        &daemon.services,
        &other,
        "usage_outbox_next",
        json!({"limit": 100}),
    )
    .unwrap();
    assert!(
        foreign.is_null(),
        "another person's outbox must remain private: {foreign}"
    );
    for payload in [
        json!({"outcome": "synced", "request_ids": ["a"]}),
        json!({"outcome": "unsendable", "request_ids": ["b"], "reason": "invalid_request"}),
    ] {
        dispatch(&daemon.services, &other, "usage_outbox_settle", payload).unwrap();
    }
    let remaining: i64 = daemon.services.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM usage_events WHERE synced_at IS NULL AND unsendable_reason IS NULL",
        [], |row| row.get(0),
    ).unwrap();
    assert_eq!(remaining, 3, "foreign settlements cannot retire any usage");
}

#[test]
fn a_drain_admitted_for_another_account_cannot_query_or_settle() {
    let (daemon, _root) = seeded();
    for (name, payload) in [
        (
            "usage_outbox_next",
            json!({"limit": 100, "expected_user_id": "old-account"}),
        ),
        (
            "usage_outbox_settle",
            json!({"outcome":"synced", "request_ids":["a"], "expected_user_id":"old-account"}),
        ),
        (
            "usage_outbox_settle",
            json!({"outcome":"unsendable", "request_ids":["b"], "reason":"invalid_request", "expected_user_id":"old-account"}),
        ),
    ] {
        let error = dispatch(&daemon.services, &context(), name, payload).unwrap_err();
        assert_eq!(error.code, "account_changed");
    }
    let batch = dispatch(
        &daemon.services,
        &context(),
        "usage_outbox_next",
        json!({"limit":100,"expected_user_id":"user-1"}),
    )
    .unwrap();
    assert_eq!(batch["events"].as_array().unwrap().len(), 2);
}
