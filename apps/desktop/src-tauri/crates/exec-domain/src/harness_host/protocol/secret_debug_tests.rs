//! A request that carries a conversation's Exec tools capability must never print it.
//!
//! The generated types derive `Debug` by default. `build.rs` replaces that derive for the types
//! that hold a capability, so any `{:?}`, `dbg!`, or `#[derive(Debug)]` on an enclosing type is safe.

use super::*;

const SECRET: &str = "capability-secret-do-not-print";

fn request<T: serde::de::DeserializeOwned>(op: &str, extra: &str) -> T {
    serde_json::from_str(&format!(
        r#"{{"op":"{op}","sessionId":"s","threadId":"t","harnessId":"codex","worktreePath":"/w",
            "mcpToken":"{SECRET}"{extra}}}"#
    ))
    .expect("a valid request")
}

fn create() -> SessionCreateRequest {
    request("session.create", "")
}

fn resume() -> SessionResumeRequest {
    request("session.resume", r#","nativeSessionId":"n""#)
}

#[test]
fn a_create_request_does_not_print_its_capability() {
    let shown = format!("{:?}", create());
    assert!(!shown.contains(SECRET), "{shown}");
    assert!(
        shown.contains("<redacted>"),
        "the field is still shown as present: {shown}"
    );
}

#[test]
fn a_resume_request_does_not_print_its_capability() {
    let shown = format!("{:?}", resume());
    assert!(!shown.contains(SECRET), "{shown}");
    assert!(shown.contains("<redacted>"), "{shown}");
}

#[test]
fn a_frame_that_encloses_a_request_does_not_print_its_capability() {
    for frame in [
        HarnessRequest::SessionCreateRequest(create()),
        HarnessRequest::SessionResumeRequest(resume()),
    ] {
        let shown = format!("{frame:?}");
        assert!(!shown.contains(SECRET), "{shown}");
    }
}

#[test]
fn a_request_without_a_capability_shows_none_and_keeps_its_other_fields() {
    let mut value = serde_json::to_value(create()).unwrap();
    value.as_object_mut().unwrap().remove("mcpToken");
    let bare: SessionCreateRequest = serde_json::from_value(value).unwrap();
    let shown = format!("{bare:?}");
    assert!(shown.contains("mcp_token: None"), "{shown}");
    assert!(shown.contains(r#"worktree_path: "/w""#), "{shown}");
}

#[test]
fn the_wire_form_still_carries_the_capability() {
    // Redacting Debug must not touch serialization: the child needs the real value.
    assert_eq!(serde_json::to_value(create()).unwrap()["mcpToken"], SECRET);
    assert_eq!(serde_json::to_value(resume()).unwrap()["mcpToken"], SECRET);
}
