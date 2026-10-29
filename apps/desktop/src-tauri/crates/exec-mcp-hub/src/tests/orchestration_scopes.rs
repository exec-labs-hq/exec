//! Orchestration access decides which swarm tools a session sees and may call.

use exec_mcp_protocol::tool::{Scope, ToolClass, ORCHESTRATION_READBACK_TOOL};

use super::orchestration_support::{
    call_is_error, descriptor, hub, listed, open, sorted, DELEGATE_TOOLS, MEMBER_TOOLS,
};
use crate::{CanvasScope, Principal};

#[test]
fn permits_orchestration_scopes() {
    let (hub, _) = hub();
    let ordinary = ["open_tool"];

    let mut none = open(&hub, "none");
    assert_eq!(listed(&mut none), sorted(&ordinary));

    let mut member = open(&hub, "member");
    let member_sees: Vec<&str> = ordinary.iter().chain(&MEMBER_TOOLS).copied().collect();
    assert_eq!(listed(&mut member), sorted(&member_sees));

    let mut delegate = open(&hub, "delegate");
    let delegate_sees: Vec<&str> = member_sees.iter().chain(&DELEGATE_TOOLS).copied().collect();
    assert_eq!(listed(&mut delegate), sorted(&delegate_sees));

    let mut readback = open(&hub, "readback");
    assert_eq!(
        listed(&mut readback),
        sorted(&[ORCHESTRATION_READBACK_TOOL])
    );
}

#[test]
fn delegation_and_an_enclosing_run_do_not_grant_loop_control() {
    let (hub, _) = hub();
    let mut delegate = open(&hub, "delegate");
    assert!(
        !listed(&mut delegate).contains(&"loop_status".to_owned()),
        "delegate rights are not a Run"
    );
    let mut with_run = open(&hub, "delegate-run");
    assert!(!listed(&mut with_run).contains(&"loop_status".to_owned()));
    assert!(call_is_error(&mut with_run, 2, "loop_status"));
}

#[test]
fn local_users_and_canvas_sessions_never_get_orchestration_tools() {
    let tool = |scope| descriptor("orchestration_send", Some(scope), ToolClass::Call);
    let canvas = Principal::Canvas(CanvasScope {
        user_id: "user".into(),
        account_epoch: 1,
        thread_id: "thread".into(),
        project_id: "cp_00000000-0000-4000-8000-000000000001".into(),
        run_id: "run".into(),
        harness_session_id: "00000000-0000-4000-8000-000000000002".into(),
        capability_id: "canvas-capability".into(),
    });
    for scope in [Scope::OrchestrationMember, Scope::OrchestrationDelegate] {
        assert!(!crate::dispatch::permits(
            &Principal::LocalUser,
            &tool(scope)
        ));
        assert!(!crate::dispatch::permits(&canvas, &tool(scope)));
    }
}

#[test]
fn max_depth_worker_never_lists_delegate_tools() {
    let (hub, provider) = hub();
    let mut member = open(&hub, "member");

    assert!(!listed(&mut member)
        .iter()
        .any(|name| DELEGATE_TOOLS.contains(&name.as_str())));
    for (index, tool) in DELEGATE_TOOLS.iter().enumerate() {
        assert!(
            call_is_error(&mut member, 10 + index as u64, tool),
            "{tool}"
        );
    }
    assert!(
        provider.calls.lock().unwrap().is_empty(),
        "no refused call reached the provider"
    );
    assert!(!call_is_error(&mut member, 20, "orchestration_status"));
}

#[test]
fn readback_permits_only_the_send_tool() {
    let (hub, provider) = hub();
    let mut readback = open(&hub, "readback");

    for tool in [
        "open_tool",
        "loop_status",
        "orchestration_status",
        "orchestration_wait",
        "orchestration_delegate",
    ] {
        assert!(call_is_error(&mut readback, 1, tool), "{tool}");
    }
    assert!(provider.calls.lock().unwrap().is_empty());
    assert!(!call_is_error(
        &mut readback,
        2,
        ORCHESTRATION_READBACK_TOOL
    ));
    assert_eq!(
        *provider.calls.lock().unwrap(),
        [ORCHESTRATION_READBACK_TOOL]
    );
}

#[test]
fn guidance_follows_who_is_asking() {
    let (hub, _) = hub();
    let instructions = |token: &str| {
        let mut agent = open(&hub, token);
        agent.send(serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}));
        agent.receive()["result"]["instructions"]
            .as_str()
            .map(str::to_owned)
    };
    assert_eq!(instructions("member").as_deref(), Some("member guidance"));
    assert_eq!(
        instructions("delegate").as_deref(),
        Some("member guidance\ndelegate guidance"),
        "a lead reads what a member reads, and more"
    );
    assert_eq!(
        instructions("none"),
        None,
        "a session with no swarm role gets none"
    );
}
