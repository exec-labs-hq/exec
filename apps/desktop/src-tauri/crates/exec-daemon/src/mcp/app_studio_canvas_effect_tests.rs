//! Native Canvas effect gate: a Starting slot admits initialization only (contracts 12.4.2, R1).
use std::time::{Duration, Instant};

use serde_json::json;

use super::support::lab;

use exec_domain::auth_session::AccountLease;
use exec_domain::harness_host::runtime::{
    CanvasBinding, CanvasMcpCapabilityPort, CanvasMcpGrantRequest, CanvasStartControl,
    ScopedSessionKind, ScopedSessionOwnership,
};
use exec_domain::SubscriberId;
use exec_mcp_hub::{CapabilityAuthority, Principal};

#[test]
fn a_canvas_call_authorizes_discovery_while_starting_but_no_native_effect_until_ready_and_prompted()
{
    let lab = lab();
    let services = &lab.daemon.services;
    let request = CanvasMcpGrantRequest {
        account: AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        },
        thread_id: "thread-1".into(),
        project_id: "cp_test".into(),
        run_id: "run-1".into(),
        harness_session_id: "session-1".into(),
    };
    services.harness.scoped_sessions.lock().unwrap().insert(
        "session-1".into(),
        ScopedSessionOwnership {
            user_id: "user-1".into(),
            owner_id: "canvas:cp_test".into(),
            harness_id: "codex".into(),
            kind: ScopedSessionKind::Canvas,
            pending_decisions: std::collections::HashMap::new(),
            canvas: Some(CanvasBinding::starting(
                1,
                "thread-1".into(),
                "cp_test".into(),
                "run-1".into(),
                SubscriberId::from_authorized_host_id("native".into()),
                CanvasStartControl::new(Instant::now() + Duration::from_secs(60)),
            )),
        },
    );
    let secret = services
        .canvas_grants
        .issue(request)
        .expect("issue needs the live Starting reservation");
    let scope = services
        .canvas_grants
        .verify_canvas(&secret)
        .expect("initialize admits the Starting slot");
    assert!(
        services.mcp.authorizes(&Principal::Canvas(scope.clone())),
        "hub authorization still accepts Starting"
    );
    let held = lab.hold(
        "call-1",
        "canvas_read",
        Principal::Canvas(scope),
        json!({"canvas": "cp_test"}),
    );
    assert_eq!(
        lab.authorize(
            "test-subscriber",
            json!({"call_id": "call-1", "canvas": "cp_test"})
        ),
        Err("not_allowed".into()),
        "a native effect needs Ready AND the first native send"
    );
    assert_eq!(
        lab.worktrees("call-1"),
        Err("not_allowed".into()),
        "worktree discovery for a tool call is an effect too"
    );
    drop(held);
}
