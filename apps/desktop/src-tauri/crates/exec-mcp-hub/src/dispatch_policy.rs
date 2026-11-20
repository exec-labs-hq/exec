//! Tool visibility and call admission use the same capability policy.
use crate::authority::{CapabilityAuthority, OrchestrationAccess};
use crate::provider::Principal;
use exec_mcp_protocol::canvas::CANVAS_TOOLS;
use exec_mcp_protocol::canvas_drawing::{extension, Extension};
use exec_mcp_protocol::tool::{Scope, ToolDescriptor, ORCHESTRATION_READBACK_TOOL};

/// Whether `principal` may call `tool`. Exhaustive on purpose: a new kind of
/// caller does not compile until this decides what it may reach.
pub(crate) fn permits(principal: &Principal, tool: &ToolDescriptor) -> bool {
    if let Principal::Conversation(scope) = principal {
        if scope.orchestration == OrchestrationAccess::Readback {
            return tool.name == ORCHESTRATION_READBACK_TOOL
                && tool.scope == Some(Scope::OrchestrationMember);
        }
    }
    match (principal, tool.scope) {
        (Principal::Canvas(_), scope) => {
            scope.is_none() && CANVAS_TOOLS.contains(&tool.name.as_str())
        }
        (Principal::LocalUser, None) => true,
        (Principal::LocalUser, Some(_)) => false,
        (Principal::Terminal(_), scope) => scope.is_none(),
        (Principal::ExternalClient(scope), required) => {
            scope.policy.allows_tool(tool)
                && match required {
                    None => true,
                    Some(Scope::LoopRun) => false,
                    Some(Scope::OrchestrationMember | Scope::OrchestrationDelegate) => {
                        scope.run_id.is_some()
                    }
                }
        }
        (Principal::Conversation(_), None) => true,
        (Principal::Conversation(scope), Some(Scope::LoopRun)) => scope.run_id.is_some(),
        (Principal::Conversation(scope), Some(Scope::OrchestrationMember)) => {
            match scope.orchestration {
                OrchestrationAccess::Member | OrchestrationAccess::Delegate => true,
                OrchestrationAccess::Readback => tool.name == ORCHESTRATION_READBACK_TOOL,
                OrchestrationAccess::None => false,
            }
        }
        (Principal::Conversation(scope), Some(Scope::OrchestrationDelegate)) => {
            scope.orchestration == OrchestrationAccess::Delegate
        }
    }
}

pub(crate) fn permits_with_authority(
    principal: &Principal,
    tool: &ToolDescriptor,
    authority: Option<&dyn CapabilityAuthority>,
) -> bool {
    permits(principal, tool)
        && authorized(principal, authority)
        && match principal {
            Principal::Conversation(scope) => authority
                .and_then(|owner| owner.external_policy_for_conversation(scope))
                .is_none_or(|policy| policy.allows_tool(tool)),
            _ => true,
        }
        && (tool.scope != Some(Scope::LoopRun)
            || matches!(principal, Principal::Conversation(scope)
                if authority.is_some_and(|authority| authority.permits_loop_run(scope))))
}

/// Existing descriptors cover these calls. A new variant cannot borrow an older grant
/// merely by sharing the top-level tool name.
pub(crate) fn permits_canvas_extension(
    principal: &Principal,
    name: &str,
    arguments: &serde_json::Value,
    authority: Option<&dyn CapabilityAuthority>,
) -> bool {
    let Some(extension) = extension(name, arguments) else {
        return true;
    };
    match principal {
        Principal::Conversation(scope) => authority.is_some_and(|owner| {
            owner.external_policy_for_conversation(scope).is_none()
                && owner.permits_canvas_extension(scope, extension.writes())
        }),
        Principal::Canvas(_) => {
            matches!(extension, Extension::Drawing { .. })
                && arguments.get("name").and_then(serde_json::Value::as_str)
                    != Some("drawing_history")
        }
        _ => false,
    }
}

pub(crate) fn authorized(
    principal: &Principal,
    authority: Option<&dyn CapabilityAuthority>,
) -> bool {
    match principal {
        // An embedded hub with no authority remains useful for provider fixtures.
        // The daemon always installs an authority, which denies unpaired callers.
        Principal::LocalUser => authority.is_none_or(|owner| owner.permits_local_user()),
        Principal::Conversation(scope) => authority.is_some_and(|owner| owner.still_valid(scope)),
        Principal::Terminal(scope) => {
            authority.is_some_and(|owner| owner.still_valid_terminal(scope))
        }
        Principal::Canvas(scope) => authority.is_some_and(|owner| owner.still_valid_canvas(scope)),
        Principal::ExternalClient(scope) => {
            authority.is_some_and(|owner| owner.still_valid_external(scope))
        }
    }
}

#[cfg(test)]
#[path = "canvas_drawing_policy_tests.rs"]
mod canvas_drawing_policy_tests;

#[cfg(test)]
mod external_regression {
    use super::*;
    use crate::ConversationScope;
    use exec_mcp_protocol::tool::{Effect, ToolClass};
    struct PairedAuthority;
    impl CapabilityAuthority for PairedAuthority {
        fn verify(&self, _: &str) -> Option<ConversationScope> {
            None
        }
        fn still_valid(&self, _: &ConversationScope) -> bool {
            false
        }
        fn permits_loop_run(&self, _: &ConversationScope) -> bool {
            false
        }
    }
    #[test]
    fn configured_authority_does_not_allow_tokenless_bypass() {
        let tool = ToolDescriptor {
            name: "browser_tabs".into(),
            title: None,
            description: "Tabs".into(),
            input_schema: serde_json::json!({"type":"object"}),
            effect: Effect::Read,
            scope: None,
            timeout_ms: None,
            max_in_flight: None,
            class: ToolClass::Call,
        };
        assert!(!permits_with_authority(
            &Principal::LocalUser,
            &tool,
            Some(&PairedAuthority)
        ));
    }
}
