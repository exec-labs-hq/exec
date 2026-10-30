//! Memory lane selection is narrowed before a request reaches the memory process.
use exec_mcp_hub::{Principal, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};

pub(super) fn restrict(
    call: &mut ToolCall,
    inherited: Option<&exec_mcp_protocol::external::ExternalPolicy>,
) -> Result<(), ToolError> {
    let policy = match &call.principal {
        Principal::ExternalClient(scope) => &scope.policy,
        _ => match inherited {
            Some(policy) => policy,
            None => return Ok(()),
        },
    };
    let args = call.arguments.as_object_mut().ok_or_else(refused)?;
    // The native session binding is the sole project selector.
    if args.contains_key("project")
        || args.contains_key("project_id")
        || args.contains_key("scope_id")
    {
        return Err(refused());
    }
    if !policy.personal_memory {
        match args.get("scope").and_then(|value| value.as_str()) {
            Some("personal" | "global") => return Err(refused()),
            None | Some("all") => {
                args.insert("scope".into(), "project".into());
            }
            _ => {}
        }
    }
    Ok(())
}
fn refused() -> ToolError {
    ToolError::new(
        ErrorCode::NotAllowed,
        "This memory is outside this connection's permissions.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_mcp_hub::ExternalScope;
    use exec_mcp_protocol::external::ExternalPolicy;
    use serde_json::json;
    use std::time::{Duration, Instant};
    fn call(args: serde_json::Value, personal_memory: bool) -> ToolCall {
        ToolCall {
            session: "socket".into(),
            call_id: "call".into(),
            tool: "memory_retrieve".into(),
            arguments: args,
            deadline: Instant::now() + Duration::from_secs(1),
            principal: Principal::ExternalClient(ExternalScope {
                connection_id: "client".into(),
                user_id: "user".into(),
                organization_id: "org".into(),
                account_epoch: 1,
                grant_revision: 1,
                session_id: "session".into(),
                thread_id: "thread".into(),
                project_id: "project".into(),
                workspace_path: "/tmp".into(),
                run_id: None,
                expires_at_ms: i64::MAX,
                policy: ExternalPolicy {
                    toolsets: vec!["memory".into()],
                    allow_write: true,
                    allow_external: false,
                    personal_memory,
                },
            }),
        }
    }
    #[test]
    fn default_and_all_reads_only_include_the_granted_project_lane() {
        for args in [json!({}), json!({"scope":"all"})] {
            let mut call = call(args, false);
            restrict(&mut call, None).unwrap();
            assert_eq!(call.arguments["scope"], "project");
        }
    }
    #[test]
    fn personal_lane_requires_explicit_approval_and_project_cannot_be_rebound() {
        assert!(restrict(&mut call(json!({"scope":"personal"}), false), None).is_err());
        assert!(restrict(&mut call(json!({"scope":"personal"}), true), None).is_ok());
        assert!(restrict(&mut call(json!({"project":"other"}), true), None).is_err());
    }
}
