use serde_json::json;

use super::*;
use crate::voice_input::protocol::{decode_voice_input_line, VoiceInputToHost};

fn caption(history: &mut LiveVoice<&str>, session: &str, role: &str, delta: &str) {
    let frame = json!({
        "t": "live_caption",
        "realtime_session_id": session,
        "role": role,
        "delta": delta,
    });
    let VoiceInputToHost::LiveCaptionMessage(message) =
        decode_voice_input_line(&frame.to_string()).unwrap()
    else {
        panic!("expected caption")
    };
    history.caption(&message);
}

#[test]
fn a_finished_call_keeps_only_its_users_ordered_caption_text_once() {
    let mut history = LiveVoice::default();
    history.started("call-1", "owner", 0);
    caption(&mut history, "call-1", "user", " Show");
    history.started("call-1", "different-account", 0);
    caption(&mut history, "old-call", "user", "stray text");
    caption(&mut history, "call-1", "user", " the first line.");
    caption(&mut history, "call-1", "assistant", "Do not store this.");
    caption(&mut history, "call-1", "user", " Then the second.");
    assert!(history.finish("old-call", 2).is_none());
    let (owner, entry) = history.finish("call-1", 5).expect("recorded voice");
    assert_eq!(owner, "owner");
    assert_eq!(
        serde_json::to_value(entry).unwrap(),
        json!({
            "id": "call:call-1",
            "kind": "voice",
            "text": "Show the first line.\nThen the second.",
            "createdAt": 5,
            "appName": "Exec",
        })
    );
    assert!(history.finish("call-1", 6).is_none());
}

#[test]
fn unadmitted_and_assistant_only_calls_are_excluded() {
    let mut history = LiveVoice::default();
    caption(&mut history, "unowned", "user", "Unowned words");
    assert!(history.finish("unowned", 1).is_none());
    history.started("empty", "owner", 0);
    caption(&mut history, "empty", "assistant", "A reply without input");
    assert!(history.finish("empty", 1).is_none());
}

#[test]
fn a_long_caption_keeps_its_prefix_at_a_utf8_boundary() {
    let mut history = LiveVoice::default();
    history.started("call", "owner", 0);
    let prefix = "x".repeat(MAX_TEXT_BYTES - 1);
    caption(&mut history, "call", "user", &prefix);
    caption(&mut history, "call", "user", "😺");
    caption(&mut history, "call", "user", "y");
    let (_, entry) = history.finish("call", 2).unwrap();
    assert_eq!(serde_json::to_value(entry).unwrap()["text"], prefix);
}

#[test]
fn overlapping_call_lifetimes_keep_their_own_captions_and_verified_owner() {
    let mut history = LiveVoice::default();
    history.started("older", "first-owner", 0);
    caption(&mut history, "older", "user", "Older");
    history.started("newer", "second-owner", 1);
    caption(&mut history, "newer", "user", "Newer call");
    caption(&mut history, "older", "user", " call");

    let (older_owner, older_entry) = history.finish("older", 1).unwrap();
    let (newer_owner, newer_entry) = history.finish("newer", 2).unwrap();
    assert_eq!(older_owner, "first-owner");
    assert_eq!(newer_owner, "second-owner");
    assert_eq!(
        serde_json::to_value(older_entry).unwrap()["text"],
        "Older call"
    );
    assert_eq!(
        serde_json::to_value(newer_entry).unwrap()["text"],
        "Newer call"
    );
}

#[test]
fn saturation_saves_the_oldest_known_captions_and_admits_new_calls() {
    let mut history = LiveVoice::default();
    for index in 0..MAX_PENDING_CALLS {
        history.started(&format!("call-{index}"), "owner", index as i64);
    }
    caption(&mut history, "call-0", "user", "Preserved");
    let (scope, entry) = history.started("overflow", "new-owner", 20).unwrap();
    assert_eq!(scope, "owner");
    assert_eq!(serde_json::to_value(entry).unwrap()["text"], "Preserved");
    assert_eq!(history.0.len(), MAX_PENDING_CALLS);
    assert!(history.finish("call-0", 21).is_none());
    caption(&mut history, "overflow", "user", "New words");
    assert_eq!(history.finish("overflow", 22).unwrap().0, "new-owner");
}

#[test]
fn disconnect_drains_only_nonempty_records_in_admission_order_and_keeps_original_scope() {
    let mut history = LiveVoice::default();
    history.started("z", "owner-before-controls-changed", 0);
    history.started("a", "different-owner", 1);
    history.started("empty", "owner", 2);
    caption(&mut history, "z", "user", "First");
    caption(&mut history, "a", "user", "Second");
    caption(&mut history, "empty", "assistant", "Do not save");

    let drained: Vec<_> = history.drain(25).collect();
    assert_eq!(drained.len(), 2);
    assert_eq!(drained[0].0, "owner-before-controls-changed");
    assert_eq!(drained[1].0, "different-owner");
    let first = serde_json::to_value(&drained[0].1).unwrap();
    assert_eq!(first["text"], "First");
    assert_eq!(first["createdAt"], 25);
    assert_eq!(
        serde_json::to_value(&drained[1].1).unwrap()["text"],
        "Second"
    );
    assert_eq!(history.drain(26).count(), 0);
}
