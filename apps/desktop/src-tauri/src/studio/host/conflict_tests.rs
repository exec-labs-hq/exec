//! Owning pure tests for the private lease-conflict value. Compiles against conflict.rs only; no host,
//! process, file or network. These are tests of NEW behavior: no historical RED is claimed.
use serde_json::{json, Value};

use super::{CallFailure, LeaseConflict, LeaseScope};
use crate::studio::host::errors;

fn busy(details: Value) -> Value {
    json!({"code": "busy", "message": "raw host text", "retryable": true, "details": details})
}

#[test]
fn exact_page_and_node_conflicts_parse_and_round_trip_to_mcp_details() {
    let page = LeaseConflict::from_response(&busy(
        json!({"holder": "agent:run-1", "scope": {"page": "0:1"}}),
    ))
    .unwrap();
    assert_eq!(
        page,
        LeaseConflict {
            holder: "agent:run-1".into(),
            scope: LeaseScope::Page("0:1".into())
        }
    );
    assert_eq!(
        page.to_details(),
        json!({"holder": "agent:run-1", "scope": {"page": "0:1"}})
    );
    let node = LeaseConflict::from_response(&busy(
        json!({"holder": "agent:mcp:session-4", "scope": {"node": "12:3"}}),
    ))
    .unwrap();
    assert_eq!(
        node.to_details(),
        json!({"holder": "agent:mcp:session-4", "scope": {"node": "12:3"}})
    );
    let longest = format!("agent:{}", "a".repeat(128));
    for holder in ["person:user_1", "system:cleanup", longest.as_str()] {
        assert!(
            LeaseConflict::from_response(&busy(json!({"holder": holder, "scope": {"page": "p"}})))
                .is_some(),
            "{holder}"
        );
    }
    assert!(LeaseConflict::from_response(&busy(
        json!({"holder": "agent:r", "scope": {"node": "n".repeat(128)}})
    ))
    .is_some());
}

#[test]
fn every_malformed_oversized_extra_or_non_busy_detail_is_discarded_never_truncated() {
    let scope = json!({"page": "0:1"});
    let cases = [
        json!({"holder": "agent:r"}), // missing scope
        json!({"scope": scope}),      // missing holder
        json!({"holder": "agent:r", "scope": scope, "path": "/etc"}), // unknown third key
        json!({"holder": "agent:r", "scope": {"page": "0:1", "node": "1:2"}}), // two scope keys
        json!({"holder": "agent:r", "scope": {}}), // zero scope keys
        json!({"holder": "agent:r", "scope": {"layer": "0:1"}}), // unknown scope key
        json!({"holder": "agent:r", "scope": {"page": 7}}), // non-string id
        json!({"holder": "agent:r", "scope": {"page": ""}}), // empty id
        json!({"holder": "agent:r", "scope": {"page": "p".repeat(129)}}), // oversized id
        json!({"holder": "agent:", "scope": scope}), // empty tail
        json!({"holder": format!("agent:{}", "a".repeat(129)), "scope": scope}), // oversized holder
        json!({"holder": "robot:r", "scope": scope}), // foreign prefix
        json!({"holder": "agent:a b", "scope": scope}), // forbidden character
        json!({"holder": 7, "scope": scope}),
        json!("details"),
        json!([1]),
    ];
    for details in cases {
        assert!(
            LeaseConflict::from_response(&busy(details.clone())).is_none(),
            "{details}"
        );
    }
    let not_busy =
        json!({"code": "not_found", "details": {"holder": "agent:r", "scope": {"page": "0:1"}}});
    assert!(LeaseConflict::from_response(&not_busy).is_none());
    assert!(LeaseConflict::from_response(&json!({"code": "busy"})).is_none());
    assert!(LeaseConflict::from_response(&Value::Null).is_none());
}

#[test]
fn a_call_failure_from_a_service_error_never_carries_a_conflict() {
    let failure: CallFailure = errors::timeout().into();
    assert_eq!(failure.error, errors::timeout());
    assert!(failure.conflict.is_none());
}
