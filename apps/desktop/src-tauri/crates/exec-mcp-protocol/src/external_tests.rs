use super::*;
use crate::tool::ToolClass;

fn policy() -> ExternalPolicy {
    ExternalPolicy {
        toolsets: vec!["browser".into(), "memory".into()],
        allow_write: true,
        allow_external: true,
        personal_memory: false,
    }
}
fn tool(name: &str, effect: Effect) -> ToolDescriptor {
    ToolDescriptor {
        name: name.into(),
        title: None,
        description: "test".into(),
        input_schema: serde_json::json!({"type":"object"}),
        effect,
        timeout_ms: None,
        max_in_flight: None,
        class: ToolClass::Call,
        scope: None,
    }
}
#[test]
fn restrictions_intersect_and_read_only_wins() {
    let value = policy()
        .restricted(&["browser".into(), "swarm".into()], true)
        .unwrap();
    assert_eq!(value.toolsets, ["browser"]);
    assert!(value.allows_tool(&tool("browser_tabs", Effect::Read)));
    assert!(!value.allows_tool(&tool("browser_open", Effect::External)));
    assert!(!value.allows_tool(&tool("browser_close", Effect::Write)));
    assert!(!value.allows_tool(&tool("browser_future", Effect::Read)));
    assert!(!value.allows_tool(&tool("orchestration_status", Effect::Read)));
}
#[test]
fn unknown_duplicate_and_empty_requests_deny() {
    for sets in [
        vec![],
        vec!["all".into()],
        vec!["browser".into(), "browser".into()],
    ] {
        assert!(policy().restricted(&sets, false).is_none());
    }
}
#[test]
fn read_annotation_cannot_enable_index_repairs_or_loop_tools() {
    let value = policy().restricted(&["memory".into()], true).unwrap();
    assert!(!value.allows_tool(&tool("memory_overview", Effect::Read)));
    assert!(value.allows_tool(&tool("memory_retrieve", Effect::Read)));
    assert!(toolset("loop_status").is_none());
}
#[test]
fn malformed_or_overlong_identity_and_path_deny() {
    let mut request = ExternalRequest {
        connection_id: "client-123".into(),
        workspace_path: "/repo".into(),
        toolsets: vec!["browser".into()],
        read_only: false,
    };
    assert!(request.valid());
    request.connection_id = "../other".into();
    assert!(!request.valid());
    request.connection_id = "ok".into();
    request.workspace_path = "\0".into();
    assert!(!request.valid());
}

#[test]
fn external_wire_proof_is_explicit_and_debug_redacts_credentials() {
    let value = serde_json::json!({"t":"hello","v":1,"token":"do-not-print-this",
        "required_principal":"external","external":{"connection_id":"approved",
            "workspace_path":"/repo","toolsets":["browser"],"read_only":true}});
    let hello: crate::hello::HelloFrame = serde_json::from_value(value.clone()).unwrap();
    assert!(!format!("{hello:?}").contains("do-not-print-this"));
    assert_eq!(serde_json::to_value(hello).unwrap(), value);
    let malformed = serde_json::json!({"connection_id":"approved","workspace_path":"/repo",
        "toolsets":["browser"],"grant_self":true});
    assert!(serde_json::from_value::<ExternalRequest>(malformed).is_err());
}

#[test]
fn external_operations_and_paid_memory_need_both_effect_permissions() {
    let mut value = policy();
    value.allow_external = false;
    assert!(!value.allows_tool(&tool("memory_remember", Effect::Write)));
    value.allow_external = true;
    value.allow_write = false;
    assert!(!value.allows_tool(&tool("browser_open", Effect::External)));
    assert!(!value.allows_tool(&tool("memory_remember", Effect::Write)));
}
