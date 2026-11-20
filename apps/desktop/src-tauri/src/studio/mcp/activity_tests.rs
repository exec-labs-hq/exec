//! Specification tests for the native activity publisher (contracts 4.3 and 12.4.2). New port: these are
//! not fail-before-fix proofs. The sink is a recording closure of the exact production parameter type
//! `&dyn Fn(&str, Value)`, so no AppHandle is needed.
use std::sync::Mutex;

use exec_daemon::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
use serde_json::{json, Value};

use super::{descriptor_effect, publish_activity, ActivityState, RUN_ACTIVITY_EVENT};

fn context(call: &str, principal: WireToolPrincipal) -> WireToolContext {
    WireToolContext {
        external_owner: None,
        call_id: call.into(),
        principal,
        account: WireToolAccount {
            user_id: "user-1".into(),
            epoch: 1,
        },
        workspace_path: None,
    }
}

fn canvas(call: &str) -> WireToolContext {
    context(
        call,
        WireToolPrincipal::Canvas {
            user_id: "user-1".into(),
            account_epoch: 1,
            thread_id: "thread-1".into(),
            project_id: "cp_scope".into(),
            run_id: "run-scope".into(),
            harness_session_id: "session-1".into(),
            capability_id: "capability-1".into(),
        },
    )
}

#[test]
fn project_run_and_call_come_only_from_the_canvas_principal_and_its_retained_call() {
    let seen: Mutex<Vec<(String, Value)>> = Mutex::new(vec![]);
    let sink = |name: &str, value: Value| seen.lock().unwrap().push((name.to_owned(), value));
    assert!(publish_activity(
        &sink,
        &canvas("call-1"),
        "canvas_update",
        ActivityState::Started
    ));
    assert!(publish_activity(
        &sink,
        &canvas("call-1"),
        "canvas_update",
        ActivityState::Finished
    ));
    let seen = seen.into_inner().unwrap();
    assert_eq!(seen.len(), 2);
    assert!(seen.iter().all(|(name, _)| name == RUN_ACTIVITY_EVENT));
    assert_eq!(
        seen[0].1,
        json!({"projectId":"cp_scope","runId":"run-scope","callId":"call-1","tool":"canvas_update",
            "effect":"write","state":"started"})
    );
    assert_eq!(seen[1].1["state"], "finished");
}

#[test]
fn non_canvas_principals_and_foreign_tools_emit_nothing() {
    let seen: Mutex<Vec<Value>> = Mutex::new(vec![]);
    let sink = |_: &str, value: Value| seen.lock().unwrap().push(value);
    assert!(!publish_activity(
        &sink,
        &context("c", WireToolPrincipal::LocalUser),
        "canvas_update",
        ActivityState::Started
    ));
    let conversation = WireToolPrincipal::Conversation {
        user_id: "user-1".into(),
        thread_id: "t".into(),
        conversation_id: "c".into(),
        run_id: Some("run-9".into()),
        capability_id: "k".into(),
    };
    assert!(!publish_activity(
        &sink,
        &context("c", conversation),
        "canvas_update",
        ActivityState::Started
    ));
    for foreign in ["browser_read", "canvas_eval", "", "CANVAS_UPDATE"] {
        assert!(
            !publish_activity(&sink, &canvas("c"), foreign, ActivityState::Started),
            "{foreign:?}"
        );
    }
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn a_context_that_fails_native_validation_publishes_nothing() {
    let seen: Mutex<Vec<Value>> = Mutex::new(vec![]);
    let sink = |_: &str, value: Value| seen.lock().unwrap().push(value);
    let blank = context(
        "   ",
        WireToolPrincipal::Canvas {
            user_id: "user-1".into(),
            account_epoch: 1,
            thread_id: "thread-1".into(),
            project_id: "cp_scope".into(),
            run_id: "run-scope".into(),
            harness_session_id: "session-1".into(),
            capability_id: "capability-1".into(),
        },
    );
    assert!(!publish_activity(
        &sink,
        &blank,
        "canvas_read",
        ActivityState::Started
    ));
    assert!(!publish_activity(
        &sink,
        &canvas(&"c".repeat(513)),
        "canvas_read",
        ActivityState::Started
    ));
    assert!(
        seen.lock().unwrap().is_empty(),
        "the validator runs before publication"
    );
}

#[test]
fn effects_are_the_existing_descriptor_effects_with_no_generate_variant() {
    let seen: Mutex<Vec<Value>> = Mutex::new(vec![]);
    let sink = |_: &str, value: Value| seen.lock().unwrap().push(value);
    for (tool, effect) in [
        ("canvas_list", "read"),
        ("canvas_open", "write"),
        ("canvas_generate_image", "external"),
        ("canvas_generation_status", "read"),
        ("canvas_media_probe", "read"),
        ("canvas_media_frame", "write"),
    ] {
        assert!(publish_activity(
            &sink,
            &canvas("c"),
            tool,
            ActivityState::Started
        ));
        assert_eq!(
            seen.lock().unwrap().last().unwrap()["effect"],
            effect,
            "{tool}"
        );
        assert!(descriptor_effect(tool).is_some());
    }
    assert!(descriptor_effect("canvas_generate").is_none());
}
