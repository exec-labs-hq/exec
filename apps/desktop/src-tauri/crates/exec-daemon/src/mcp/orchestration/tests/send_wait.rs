//! Messaging and waiting, called as the hub calls them, over a real ledger.

use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, Scope, ToolClass};
use serde_json::json;

use super::support::{code_of, fixture};

#[test]
fn the_eight_tools_are_listed_by_scope_and_only_the_wait_is_parked() {
    let tools = fixture().provider.catalog();
    let seen: Vec<(&str, Scope, ToolClass)> = tools
        .iter()
        .map(|t| (t.name.as_str(), t.scope.unwrap(), t.class))
        .collect();
    assert_eq!(
        seen,
        [
            (
                "orchestration_send",
                Scope::OrchestrationMember,
                ToolClass::Call
            ),
            (
                "orchestration_status",
                Scope::OrchestrationMember,
                ToolClass::Call
            ),
            (
                "orchestration_wait",
                Scope::OrchestrationMember,
                ToolClass::Parked
            ),
            (
                "orchestration_report",
                Scope::OrchestrationMember,
                ToolClass::Call
            ),
            (
                "orchestration_catalog",
                Scope::OrchestrationDelegate,
                ToolClass::Call
            ),
            (
                "orchestration_delegate",
                Scope::OrchestrationDelegate,
                ToolClass::Call
            ),
            (
                "orchestration_stop",
                Scope::OrchestrationDelegate,
                ToolClass::Call
            ),
            (
                "orchestration_lease",
                Scope::OrchestrationDelegate,
                ToolClass::Call
            ),
        ]
    );
    let wait = tools
        .iter()
        .find(|t| t.name == "orchestration_wait")
        .unwrap();
    assert!(
        wait.timeout_ms.unwrap() > 30_000,
        "the hub waits longer than the longest wait"
    );
}

#[test]
fn a_parent_sends_and_an_exact_repeat_is_the_same_message() {
    let f = fixture();
    let call = json!({ "to": "a", "kind": "directive", "text": "Focus on the parser." });

    let first = f.root("orchestration_send", call.clone()).unwrap();
    let again = f.root("orchestration_send", call).unwrap();

    assert_eq!(first["recipients"], 1);
    assert_eq!(
        (first["replayed"].as_bool(), again["replayed"].as_bool()),
        (Some(false), Some(true))
    );
    assert_eq!(first["messageId"], again["messageId"]);
    assert_eq!(
        (first["state"].as_str(), first["lane"].as_str()),
        (Some("queued"), Some("none"))
    );
    let changed = f
        .root(
            "orchestration_send",
            json!({ "to": "a", "kind": "directive", "text": "Now the lexer." }),
        )
        .unwrap();
    assert_ne!(
        changed["messageId"], first["messageId"],
        "different words, different message"
    );
}

#[test]
fn arguments_are_decoded_strictly_and_named_when_wrong() {
    let f = fixture();
    let field_of = |tool: &str, arguments: serde_json::Value| {
        let error = f.root(tool, arguments).unwrap_err();
        assert_eq!(code_of(&error), "invalid_arguments", "{tool}");
        error.details.unwrap()["field"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let send = "orchestration_send";
    assert_eq!(
        field_of(
            send,
            json!({ "to": "a", "kind": "hint", "text": "x", "path": "/etc" })
        ),
        "path"
    );
    assert_eq!(field_of(send, json!({ "kind": "hint", "text": "x" })), "to");
    assert_eq!(
        field_of(send, json!({ "to": "a", "kind": "shout", "text": "x" })),
        "kind"
    );
    assert_eq!(
        field_of(send, json!({ "to": "a", "kind": "hint", "text": 7 })),
        "text"
    );
    assert_eq!(
        field_of(send, json!({ "to": "a", "kind": "hint", "text": "" })),
        "text"
    );
    assert_eq!(
        field_of(
            send,
            json!({ "to": "a", "kind": "hint", "text": "x", "artifacts": [1] })
        ),
        "artifacts"
    );
    assert_eq!(
        field_of(
            send,
            json!({ "to": "a", "kind": "hint", "text": "x", "interrupt": "yes" })
        ),
        "interrupt"
    );
    assert_eq!(field_of(send, json!("not an object")), "arguments");
    assert_eq!(field_of("orchestration_catalog", json!({ "x": 1 })), "x");
}

#[test]
fn a_refusal_carries_its_code_a_sentence_and_whether_to_retry() {
    let f = fixture();
    let error = f
        .call(
            "conv-a",
            "c",
            "orchestration_send",
            json!({ "to": "/root/b", "kind": "hint", "text": "x" }),
        )
        .unwrap_err();
    assert_eq!(code_of(&error), "invalid_recipient");
    let error = f
        .root(
            "orchestration_send",
            json!({ "to": "parent", "kind": "hint", "text": "x" }),
        )
        .unwrap_err();
    assert_eq!(code_of(&error), "no_parent");
    assert_eq!(error.details.as_ref().unwrap()["retryable"], false);
    assert!(!error.message.contains("no_parent"), "{}", error.message);
    let error = f
        .call(
            "conv-nobody",
            "c",
            "orchestration_send",
            json!({ "to": "parent", "kind": "hint", "text": "x" }),
        )
        .unwrap_err();
    assert_eq!(code_of(&error), "not_found");
}

#[test]
fn a_session_that_is_not_a_conversation_is_not_allowed() {
    let f = fixture();
    let error = f
        .provider
        .call(ToolCall {
            call_id: "c".into(),
            session: "s".into(),
            tool: "orchestration_send".into(),
            principal: Principal::LocalUser,
            arguments: json!({}),
            deadline: Instant::now() + Duration::from_secs(1),
        })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::NotAllowed);
}

#[test]
fn a_wait_returns_who_wrote_and_what_kind_and_otherwise_times_out() {
    let f = fixture();
    f.root(
        "orchestration_send",
        json!({ "to": "a", "kind": "hint", "text": "Careful." }),
    )
    .unwrap();

    let ready = f
        .call(
            "conv-a",
            "w1",
            "orchestration_wait",
            json!({ "timeoutMs": 1000 }),
        )
        .unwrap();
    assert_eq!(
        (ready["ready"].as_bool(), ready["reason"].as_str()),
        (Some(true), Some("message"))
    );
    assert_eq!(ready["unread"], 1);
    assert_eq!(ready["summary"][0]["from"], "/root");
    assert_eq!(ready["summary"][0]["kind"], "hint");
    assert!(
        ready["summary"][0].get("text").is_none(),
        "a wait carries no message text"
    );

    let quiet = f
        .root("orchestration_wait", json!({ "timeoutMs": 1000 }))
        .unwrap();
    assert_eq!(
        (quiet["ready"].as_bool(), quiet["reason"].as_str()),
        (Some(false), Some("timeout"))
    );
    let error = f
        .call(
            "conv-a",
            "w3",
            "orchestration_wait",
            json!({ "timeoutMs": 5 }),
        )
        .unwrap_err();
    assert_eq!(code_of(&error), "invalid_arguments");
}

#[test]
fn cancelling_a_call_ends_its_parked_wait() {
    let f = Arc::new(fixture());
    let waiting = f.clone();
    let handle = thread::spawn(move || {
        waiting
            .call(
                "conv-root",
                "wait-1",
                "orchestration_wait",
                json!({ "timeoutMs": 30000 }),
            )
            .unwrap()
    });
    // Cancel until the wait has registered and ends.
    let started = Instant::now();
    while !handle.is_finished() {
        f.provider.cancel("wait-1");
        thread::sleep(Duration::from_millis(10));
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the wait did not end"
        );
    }
    assert_eq!(handle.join().unwrap()["reason"], "closing");
}
