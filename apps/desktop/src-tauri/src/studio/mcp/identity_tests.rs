//! Owning pure tests (no app/host/network) for identity and authority-response parsing. New behavior: no historical RED.
use std::time::Duration;

use serde_json::{json, Value};

use super::{call_deadline, call_deadline_for_tool, hidden_client_id, host_actor, parse};

fn response(actor: &str, run: Option<&str>) -> Value {
    let mut value = json!({
        "thread_id": "thread-1", "worktree_path": "/tmp/wt", "roots": ["/tmp/wt"],
        "actor": actor, "account_epoch": 1,
    });
    if let Some(run) = run {
        value["run_id"] = json!(run);
    }
    value
}

#[test]
fn hidden_client_ids_are_mcp_plus_64_lowercase_hex_and_deterministic() {
    let id = hidden_client_id("session-17");
    assert_eq!(id, hidden_client_id("session-17"));
    assert_ne!(id, hidden_client_id("session-18"));
    let hash = id.strip_prefix("mcp:").unwrap();
    assert_eq!(hash.len(), 64);
    assert!(hash
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    assert!(id.len() <= 128, "bind_client limit");
}

#[test]
fn host_actor_follows_the_host_regex_exactly() {
    assert!(host_actor("agent:mcp:session-18446744073709551615"));
    assert!(host_actor("agent:3f9c2a8e-1b7d-4c55-9e0a-0123456789ab"));
    assert!(host_actor(&format!("agent:{}", "a".repeat(128))));
    for bad in [
        "agent:",
        "person:u",
        "system:x",
        "agent:a b",
        "agent:a/b",
        "agent:é",
        "mcp:session-1",
    ] {
        assert!(!host_actor(bad), "{bad}");
    }
    assert!(!host_actor(&format!("agent:{}", "a".repeat(129))));
}

#[test]
fn only_the_two_legitimate_actor_run_pairs_parse() {
    assert!(parse(response("agent:run-1", Some("run-1"))).is_ok());
    assert!(parse(response("agent:mcp:session-4", None)).is_ok());
    for (actor, run) in [
        ("person:user-1", None),        // never a person origin
        ("agent:run-2", Some("run-1")), // actor must be derived from the run
        ("agent:run-1", None),          // a bare agent actor needs its run
        ("system:cleanup", None),
    ] {
        assert!(parse(response(actor, run)).is_err(), "{actor} {run:?}");
    }
}

#[test]
fn unknown_fields_zero_epoch_and_oversized_values_are_refused() {
    let mut extra = response("agent:mcp:session-4", None);
    extra["user_id"] = json!("user-2");
    assert!(parse(extra).is_err());
    let mut zero = response("agent:mcp:session-4", None);
    zero["account_epoch"] = json!(0);
    assert!(parse(zero).is_err());
    let mut long = response("agent:mcp:session-4", None);
    long["worktree_path"] = json!("x".repeat(4097));
    assert!(parse(long).is_err());
    let mut roots = response("agent:mcp:session-4", None);
    roots["roots"] = json!([]);
    assert!(parse(roots).is_err());
}

#[test]
fn the_deadline_never_outlives_timeout_the_42_second_bound_or_grant_expiry() {
    let now = 1_000_000;
    let far = call_deadline(Duration::from_secs(600), None, now).unwrap();
    assert!(far.saturating_duration_since(std::time::Instant::now()) <= Duration::from_secs(42));
    let grant = call_deadline(Duration::from_secs(30), Some(now + 2_000), now).unwrap();
    assert!(grant.saturating_duration_since(std::time::Instant::now()) <= Duration::from_secs(2));
    assert!(call_deadline(Duration::from_secs(30), Some(now), now).is_err());
    assert!(call_deadline(Duration::from_secs(30), Some(now - 1), now).is_err());
    assert!(call_deadline(Duration::ZERO, None, now).is_err());
}

#[test]
fn video_project_package_uses_its_declared_deadline() {
    let before = std::time::Instant::now();
    let deadline =
        call_deadline_for_tool("video_project_package", Duration::from_secs(60), None, 0).unwrap();
    assert!(deadline.duration_since(before) >= Duration::from_secs(60));
}
