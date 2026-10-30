//! Child capabilities carry the enclosing Run, not authority over its Loop.
use super::*;
use exec_domain::store::orchestration::Bind;
use exec_mcp_hub::{CapabilityAuthority, Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use std::time::Instant;

fn child(fx: &Fixture, role: &str) -> String {
    let now = SystemClock.now_millis();
    fx.store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO orchestration_workers(
           id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
           current_generation,created_at_ms,updated_at_ms,role,name,path)
         VALUES('root','run-1','r','Root',1,'mutating','Root','Root','active',1,1,1,
                'orchestrator','root','/root');
         INSERT INTO orchestration_workers(
           id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
           current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path)
         VALUES('child','run-1','r','Child',0,'read_only','Child','Child','starting',1,1,1,
                'root','{role}','child','/root/child');
         INSERT INTO orchestration_worker_attempts(
           worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
         VALUES('child',1,0,'managed','codex','admitting',0);"
        ))
        .unwrap();
    match fx
        .store
        .orchestration_bind("child", 1, "conv-chat", None, Some(now + 60_000), now)
        .unwrap()
    {
        Bind::Bound {
            secret: Some(secret),
        } => secret,
        other => panic!("expected a bound child: {other:?}"),
    }
}

const TOOLS: [&str; 3] = ["loop_status", "loop_history", "loop_report"];

#[test]
fn actual_child_grants_never_list_or_admit_parent_loop_tools() {
    for role in ["worker", "orchestrator"] {
        let fx = fixture();
        let token = child(&fx, role);
        for readback in [false, true] {
            if readback {
                fx.store
                    .downgrade_conversation_capability_to_readback(
                        "conv-chat",
                        SystemClock.now_millis() + 60_000,
                    )
                    .unwrap();
            }
            let (mut agent, welcome) = Agent::connect(&fx.hub, Some(&token));
            assert_eq!(welcome["t"], "welcome");
            agent.write(json!({"jsonrpc":"2.0","id":99,"method":"tools/list"}));
            let listing = agent.read();
            assert_eq!(
                listing["result"]["tools"],
                json!([]),
                "{role}, readback={readback}"
            );
            for tool in TOOLS {
                assert_eq!(
                    agent.call(tool, json!({"status":"achieved","summary":"No."}))["isError"],
                    true,
                    "{tool}"
                );
            }
        }
    }
}

#[test]
fn the_provider_rechecks_control_identity_and_capability_before_every_loop_tool() {
    for role in ["worker", "orchestrator"] {
        let fx = fixture();
        let token = child(&fx, role);
        let authority = StoreAuthority::new(fx.store.clone(), Arc::new(SystemClock));
        for readback in [false, true] {
            if readback {
                fx.store
                    .downgrade_conversation_capability_to_readback(
                        "conv-chat",
                        SystemClock.now_millis() + 60_000,
                    )
                    .unwrap();
            }
            let scope = authority.verify(&token).unwrap();
            assert_eq!(scope.run_id.as_deref(), Some("run-1"));
            let provider =
                LoopsProvider::new(fx.store.clone(), Arc::new(SystemClock), fx.events.clone());
            for tool in TOOLS {
                let result = provider.call(ToolCall {
                    call_id: "call".into(),
                    session: "s".into(),
                    tool: tool.into(),
                    principal: Principal::Conversation(scope.clone()),
                    arguments: if tool == "loop_report" {
                        json!({"status":"achieved","summary":"No."})
                    } else {
                        json!({})
                    },
                    deadline: Instant::now() + Duration::from_secs(1),
                });
                assert_eq!(
                    result.unwrap_err().code,
                    ErrorCode::NotAllowed,
                    "{role}: {tool}"
                );
            }
        }
    }
    let fx = fixture();
    let authority = StoreAuthority::new(fx.store.clone(), Arc::new(SystemClock));
    let scope = authority.verify(&fx.token).unwrap();
    fx.store
        .revoke_conversation_capability("conv-1", SystemClock.now_millis())
        .unwrap();
    let provider = LoopsProvider::new(fx.store.clone(), Arc::new(SystemClock), fx.events.clone());
    for tool in TOOLS {
        let result = provider.call(ToolCall {
            call_id: "call".into(),
            session: "s".into(),
            tool: tool.into(),
            principal: Principal::Conversation(scope.clone()),
            arguments: if tool == "loop_report" {
                json!({"status":"achieved","summary":"No."})
            } else {
                json!({})
            },
            deadline: Instant::now() + Duration::from_secs(1),
        });
        assert_eq!(
            result.unwrap_err().code,
            ErrorCode::NotAllowed,
            "revoked: {tool}"
        );
    }
}
