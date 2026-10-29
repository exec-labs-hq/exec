use super::super::message_fixture::NOW;
use super::super::send_fixture::{bound_swarm, outgoing};
use crate::orchestration::message::MessageKind;

#[test]
fn superseded_statuses_still_consume_the_accepted_send_budget() {
    let swarm = bound_swarm();
    for n in 0..6 {
        swarm
            .say(
                &swarm.a,
                &outgoing("parent", MessageKind::Status, &format!("s{n}")),
            )
            .unwrap();
    }
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages"),
        1
    );
    assert_eq!(
        swarm.code(&swarm.a, &outgoing("parent", MessageKind::Status, "s6")),
        "rate_limited"
    );
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_send_events"),
        6
    );
    // Replays consume no additional budget and the rolling window eventually frees it.
    assert!(
        swarm
            .say(&swarm.a, &outgoing("parent", MessageKind::Status, "s5"))
            .unwrap()
            .delivered[0]
            .replayed
    );
    assert!(swarm
        .say_at(
            &swarm.a,
            &outgoing("parent", MessageKind::Status, "later"),
            None,
            NOW + 60_001
        )
        .is_ok());
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_send_events"),
        1
    );
}
