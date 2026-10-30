//! Parked waits draw from their own pool and are freed on cancel and session end.

use serde_json::json;

use super::orchestration_support::{call_is_error, eventually, hub, open, park};

#[test]
fn parked_wait_does_not_consume_in_flight_slots() {
    let (hub, provider) = hub();
    let mut agent = open(&hub, "member");

    park(&mut agent, 1, &provider);

    assert_eq!(hub.gate.parked(), 1);
    assert_eq!(
        hub.gate.running(),
        0,
        "a parked wait holds no in-flight slot"
    );
    assert!(
        !call_is_error(&mut agent, 2, "orchestration_status"),
        "the session still works"
    );
}

#[test]
fn a_session_parks_one_wait_at_a_time_and_other_sessions_are_unaffected() {
    let (hub, provider) = hub();
    let mut first = open(&hub, "member");
    park(&mut first, 1, &provider);

    assert!(
        call_is_error(&mut first, 2, "orchestration_wait"),
        "a second wait in the same session is busy"
    );
    assert_eq!(hub.gate.parked(), 1);
    let mut other = open(&hub, "delegate");
    other.call(1, "orchestration_wait", json!({}));
    eventually("a second session to park", || hub.gate.parked() == 2);
}

#[test]
fn parked_wait_released_on_cancel_and_on_session_end() {
    let (hub, provider) = hub();
    let mut agent = open(&hub, "member");
    park(&mut agent, 1, &provider);

    agent
        .send(json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}));
    eventually("a cancelled wait to free its slot", || {
        hub.gate.parked() == 0
    });

    park(&mut agent, 2, &provider);
    drop(agent);
    eventually("an ended session to free its slot", || {
        hub.gate.parked() == 0
    });
}
