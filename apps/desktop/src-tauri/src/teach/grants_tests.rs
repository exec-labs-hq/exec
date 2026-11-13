use serde_json::json;

use super::*;

const NOW: u64 = 1_000;

fn step(id: &str) -> Value {
    json!({ "id": id, "say": "This side is B.", "anchor": { "type": "board" },
            "ops": [{ "op": "line", "from": [0.1, 0.1], "to": [0.5, 0.5], "id": format!("m-{id}") }] })
}

fn frame_step(id: &str, frame: &str) -> Value {
    json!({ "id": id, "say": "Click here.", "anchor": { "type": "frame", "frameId": frame }, "ops": [] })
}

fn granted() -> Grants {
    let mut grants = Grants::default();
    grants.begin("c1", NOW).unwrap();
    grants
}

#[test]
fn nobody_teaches_without_a_grant_and_a_grant_names_one_conversation() {
    let mut grants = Grants::default();
    assert_eq!(
        grants.add_step("c1", step("a"), None, NOW).unwrap_err(),
        Refusal::NotGranted
    );
    grants.begin("c1", NOW).unwrap();
    assert!(grants.add_step("c1", step("a"), None, NOW).is_ok());
    assert_eq!(
        grants.add_step("c2", step("a"), None, NOW).unwrap_err(),
        Refusal::NotGranted,
        "another conversation does not inherit it"
    );
    assert_eq!(grants.finish("c2", NOW).unwrap_err(), Refusal::NotGranted);
}

#[test]
fn steps_are_numbered_in_order_and_the_title_comes_with_the_first() {
    let mut grants = granted();
    let first = grants
        .add_step("c1", step("a"), Some("  How lines work\n"), NOW)
        .unwrap();
    assert_eq!(
        (first.index, first.title.as_deref()),
        (0, Some("How lines work"))
    );
    let second = grants
        .add_step("c1", step("b"), Some("ignored later"), NOW)
        .unwrap();
    assert_eq!((second.index, second.title), (1, None));
    assert_eq!(first.lesson_id, second.lesson_id);
    assert_eq!(grants.step_count("c1"), 2);
    assert_eq!(grants.step("c1", &first.lesson_id, 1), Some(&second.step));
    assert_eq!(
        grants.step("c1", "lesson-99", 1),
        None,
        "a lesson id from somewhere else finds nothing"
    );
    assert_eq!(grants.step("c1", &first.lesson_id, 2), None);
}

#[test]
fn a_new_request_starts_a_new_lesson_with_a_new_id() {
    let mut grants = granted();
    let one = grants
        .add_step("c1", step("a"), None, NOW)
        .unwrap()
        .lesson_id;
    grants.begin("c1", NOW).unwrap();
    assert_eq!(grants.step_count("c1"), 0);
    let two = grants
        .add_step("c1", step("a"), None, NOW)
        .unwrap()
        .lesson_id;
    assert_ne!(one, two);
}

#[test]
fn a_step_that_breaks_the_board_contract_is_refused_with_a_reason_and_not_kept() {
    let mut grants = granted();
    grants.add_step("c1", step("a"), None, NOW).unwrap();
    let bad = json!({ "id": "b", "say": "x", "anchor": { "type": "board" }, "ops": [{ "op": "spiral" }] });
    let Err(Refusal::Invalid(reason)) = grants.add_step("c1", bad, None, NOW) else {
        panic!("accepted")
    };
    assert!(reason.contains("unknown op"), "{reason}");
    assert_eq!(
        grants.step_count("c1"),
        1,
        "a refused step leaves the lesson as it was"
    );
    // The same id twice is caught across steps, not only within one.
    assert!(matches!(
        grants.add_step("c1", step("a"), None, NOW),
        Err(Refusal::Invalid(_))
    ));
}

#[test]
fn a_lesson_is_bounded_in_steps() {
    let mut grants = granted();
    for i in 0..MAX_STEPS {
        grants.add_step("c1", json!({ "id": format!("s{i}"), "say": "x", "anchor": { "type": "board" }, "ops": [] }), None, NOW).unwrap();
    }
    let Err(Refusal::Invalid(reason)) = grants.add_step("c1", step("last"), None, NOW) else {
        panic!()
    };
    assert!(reason.contains("explain_end"));
}

#[test]
fn a_frame_step_needs_a_capture_this_lesson_took() {
    let mut grants = granted();
    let Err(Refusal::Invalid(reason)) = grants.add_step("c1", frame_step("a", "f1"), None, NOW)
    else {
        panic!()
    };
    assert!(reason.contains("screen_read"));
    grants.note_frame("c1", "f1", NOW).unwrap();
    assert!(grants
        .add_step("c1", frame_step("a", "f1"), None, NOW)
        .is_ok());
    assert!(
        grants
            .add_step("c1", frame_step("b", "f2"), None, NOW)
            .is_err(),
        "another capture is not this one"
    );
    // A frame noted for one conversation is not usable by another.
    grants.begin("c2", NOW).unwrap();
    assert!(grants
        .add_step("c2", frame_step("a", "f1"), None, NOW)
        .is_err());
}

#[test]
fn a_lesson_can_use_a_bounded_number_of_captures() {
    let mut grants = granted();
    for i in 0..MAX_FRAMES {
        grants.note_frame("c1", &format!("f{i}"), NOW).unwrap();
    }
    assert!(
        grants.note_frame("c1", "f0", NOW).is_ok(),
        "noting one again is free"
    );
    assert!(grants.note_frame("c1", "extra", NOW).is_err());
}

#[test]
fn stopping_ends_teaching_and_tells_the_agent_why() {
    let mut grants = granted();
    grants.add_step("c1", step("a"), None, NOW).unwrap();
    grants.stop("c1");
    for result in [
        grants.add_step("c1", step("b"), None, NOW).map(|_| ()),
        grants.finish("c1", NOW).map(|_| ()),
        grants.note_frame("c1", "f", NOW),
    ] {
        assert_eq!(result.unwrap_err(), Refusal::Stopped);
    }
    assert!(Refusal::Stopped.message().contains("stopped"));
}

#[test]
fn finishing_closes_the_lesson_and_needs_at_least_one_step() {
    let mut grants = granted();
    assert!(matches!(grants.finish("c1", NOW), Err(Refusal::Invalid(_))));
    let added = grants.add_step("c1", step("a"), None, NOW).unwrap();
    assert_eq!(
        grants.finish("c1", NOW).unwrap(),
        Finished {
            lesson_id: added.lesson_id,
            steps: 1,
            title: None,
            script: vec![step("a")],
        }
    );
    assert!(matches!(
        grants.add_step("c1", step("b"), None, NOW),
        Err(Refusal::Invalid(_))
    ));
}

#[test]
fn an_unused_grant_expires_but_use_keeps_it_alive() {
    let mut grants = granted();
    grants
        .add_step("c1", step("a"), None, NOW + GRANT_TTL_MS - 1)
        .unwrap();
    assert!(
        grants
            .add_step("c1", step("b"), None, NOW + 2 * GRANT_TTL_MS - 2)
            .is_ok(),
        "use restarts the clock"
    );
    assert_eq!(
        grants
            .add_step("c1", step("c"), None, NOW + 3 * GRANT_TTL_MS)
            .unwrap_err(),
        Refusal::NotGranted
    );
}

#[test]
fn only_a_bounded_number_of_conversations_teach_at_once() {
    let mut grants = Grants::default();
    for i in 0..MAX_GRANTS {
        grants.begin(&format!("c{i}"), NOW).unwrap();
    }
    assert!(grants.begin("overflow", NOW).is_err());
    assert!(
        grants.begin("c0", NOW).is_ok(),
        "an existing conversation can start over"
    );
    grants.end("c1");
    assert!(grants.begin("overflow", NOW).is_ok());
}
