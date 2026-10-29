//! Reading the inbox and the roster, stopping agents, and holding the write lease.

use serde_json::{json, Value};

use super::support::{code_of, fixture};

fn delegate(
    f: &super::support::Fixture,
    items: Value,
) -> Result<Value, exec_mcp_protocol::tool::ToolError> {
    f.root("orchestration_delegate", json!({ "items": items }))
}

#[test]
fn the_status_lists_the_parent_first_and_the_inbox_as_envelopes_with_a_cursor() {
    let f = fixture();
    f.root(
        "orchestration_send",
        json!({ "to": "a", "kind": "directive", "text": "Go." }),
    )
    .unwrap();

    let status = f
        .call("conv-a", "s", "orchestration_status", json!({}))
        .unwrap();
    assert_eq!(status["self"]["path"], "/root/a");
    assert_eq!(
        status["roster"][0]["path"], "/root",
        "its parent leads the roster"
    );
    let inbox = &status["inbox"];
    assert_eq!(inbox["unread"], 1);
    let envelope = &inbox["entries"][0];
    assert_eq!(
        (
            envelope["kind"].as_str(),
            envelope["authority"].as_str(),
            envelope["relation"].as_str()
        ),
        (Some("directive"), Some("directive"), Some("parent"))
    );
    assert_eq!(envelope["from"]["path"], "/root");
    let cursor = status["cursor"].as_str().unwrap().to_string();
    assert!(
        cursor.parse::<i64>().is_ok(),
        "the cursor is a string, as the contract says"
    );

    let read = f
        .call(
            "conv-a",
            "s2",
            "orchestration_status",
            json!({ "since": cursor }),
        )
        .unwrap();
    assert_eq!(read["inbox"]["unread"], 0);
    assert_eq!(read["inbox"]["entries"], json!([]));
    assert_eq!(read["omitted"], json!({ "rosterRows": 0, "messages": 0 }));
    let wrong = f
        .call(
            "conv-a",
            "s3",
            "orchestration_status",
            json!({ "since": "soon" }),
        )
        .unwrap_err();
    assert_eq!(wrong.details.unwrap()["field"], "since");
    let messages = f
        .root("orchestration_status", json!({ "include": ["messages"] }))
        .unwrap();
    assert!(messages.get("inbox").is_none() && messages["messages"]["entries"].is_array());
}

#[test]
fn a_stop_names_what_it_did_and_a_stranger_is_refused() {
    let f = fixture();
    delegate(
        &f,
        json!([{ "name": "r1", "role": "reviewer", "task": "Look." }]),
    )
    .unwrap();

    let interrupted = f
        .root(
            "orchestration_stop",
            json!({ "target": "/root/r1", "mode": "interrupt" }),
        )
        .unwrap();
    assert_eq!(
        interrupted,
        json!({ "state": "interrupted", "affected": 1 })
    );
    let stopped = f
        .root(
            "orchestration_stop",
            json!({ "target": "/root/r1", "reason": "enough" }),
        )
        .unwrap();
    assert_eq!(
        (stopped["state"].as_str(), stopped["affected"].as_i64()),
        (Some("stopping"), Some(1))
    );
    assert!(stopped["operationId"].is_string());
    assert_eq!(
        *f.machine.sweeps.lock().unwrap(),
        1,
        "the teardown was started"
    );

    assert_eq!(
        code_of(
            &f.root("orchestration_stop", json!({ "target": "/root" }))
                .unwrap_err()
        ),
        "cannot_stop_self"
    );
    assert_eq!(
        code_of(
            &f.call(
                "conv-a",
                "c",
                "orchestration_stop",
                json!({ "target": "/root/r1" })
            )
            .unwrap_err()
        ),
        "not_allowed"
    );
    let bad = f
        .root(
            "orchestration_stop",
            json!({ "target": "/root/r1", "mode": "kill" }),
        )
        .unwrap_err();
    assert_eq!(bad.details.unwrap()["field"], "mode");
}

#[test]
fn the_lease_is_taken_read_and_released_and_a_promotion_needs_a_winner() {
    let f = fixture();
    let taken = f
        .root("orchestration_lease", json!({ "action": "acquire" }))
        .unwrap();
    assert_eq!(
        (
            taken["held"].as_bool(),
            taken["holder"].as_str(),
            taken["worktreeKey"].as_str()
        ),
        (Some(true), Some("/root"), Some("thread-1"))
    );
    assert!(taken["fence"].as_i64().unwrap() >= 1 && taken["expiresAtMs"].is_i64());
    let status = f
        .root("orchestration_lease", json!({ "action": "status" }))
        .unwrap();
    assert_eq!(status["holder"], "/root");
    let released = f
        .root("orchestration_lease", json!({ "action": "release" }))
        .unwrap();
    assert_eq!(
        (released["held"].as_bool(), released["holder"].clone()),
        (Some(false), Value::Null)
    );

    let field = |arguments: Value| {
        f.root("orchestration_lease", arguments)
            .unwrap_err()
            .details
            .unwrap()["field"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_eq!(field(json!({ "action": "promote" })), "winnerPath");
    assert_eq!(
        field(json!({ "action": "acquire", "winnerPath": "/root/a" })),
        "winnerPath"
    );
    assert_eq!(field(json!({ "action": "steal" })), "action");
    let promote = f
        .root(
            "orchestration_lease",
            json!({ "action": "promote", "winnerPath": "/root/a" }),
        )
        .unwrap_err();
    assert_eq!(
        code_of(&promote),
        "invalid_winner_path",
        "a shared worker has no worktree to promote"
    );
}
