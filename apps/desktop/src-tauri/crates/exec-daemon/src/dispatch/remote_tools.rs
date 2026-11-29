//! Owner-scoped inspection & control for headless remote tools (`remote_tool_state`, `remote_tool_action`).

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::support::unsupported;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "remote_tool_state" | "remote_tool_action")
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    let user_id = context.principal.user_id.trim();
    if user_id.is_empty() {
        return Err(ServiceError::new(
            "not_allowed",
            "Sign in to access remote tools.",
            false,
        ));
    }

    match name {
        "remote_tool_state" => inspect_state(services, user_id, &payload),
        "remote_tool_action" => perform_action(services, user_id, &payload),
        other => Err(unsupported(other)),
    }
}

fn opt_str<'a>(val: &'a Value, snake: &str, camel: &str) -> Option<&'a str> {
    val.get(snake)
        .or_else(|| val.get(camel))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn opt_bool(val: &Value, snake: &str, camel: &str) -> bool {
    val.get(snake)
        .or_else(|| val.get(camel))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn inspect_state(services: &Services, user_id: &str, args: &Value) -> Result<Value, ServiceError> {
    let rt = &services.remote_tools;
    let kind = opt_str(args, "kind", "kind").unwrap_or("all");
    let conv_id = opt_str(args, "conversation_id", "conversationId");
    let thread_id = opt_str(args, "thread_id", "threadId");
    let proj_id = opt_str(args, "project_id", "projectId");
    let loop_id = opt_str(args, "loop_id", "loopId");
    let include_shot = opt_bool(args, "include_screenshot", "includeScreenshot");
    let include_files = opt_bool(args, "include_files", "includeFiles");

    if kind == "computer" {
        if conv_id.is_some() || thread_id.is_some() || proj_id.is_some() {
            let _ = rt.resolve_owner_scope(user_id, conv_id, thread_id, proj_id)?;
        }
        let state = rt
            .computer
            .public_state_for_user(user_id, conv_id, include_shot)?;
        return Ok(json!({ "computer": state }));
    }
    if kind == "custom_mcp" {
        let lid = loop_id
            .ok_or_else(|| ServiceError::new("invalid_request", "Provide 'loop_id'.", false))?;
        rt.verify_loop_owner(user_id, lid)?;
        return Ok(json!({ "customMcp": rt.custom_mcp.active_grants_json(user_id, lid) }));
    }
    if kind == "summary" && conv_id.is_none() && thread_id.is_none() && proj_id.is_none() {
        return Ok(rt.summary_banner());
    }

    let scope = rt.resolve_owner_scope(user_id, conv_id, thread_id, proj_id)?;
    let tab = args
        .get("tab")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    let art_id = opt_str(args, "artifact_id", "artifactId");
    let canvas_id = opt_str(args, "canvas_id", "canvasId");

    let mut out = json!({
        "projectId": scope.project_id,
        "threadId": scope.thread_id,
        "conversationId": scope.conversation_id,
        "headlessToolsActive": crate::remote_tools::headless_tools_enabled(),
    });
    if matches!(kind, "all" | "browser") {
        out["browser"] = rt.browser.state_for_scope(&scope, tab, include_shot);
    }
    if matches!(kind, "all" | "artifacts") {
        out["artifacts"] = rt
            .artifacts
            .state_for_scope(&scope, art_id, include_files)?;
    }
    if matches!(kind, "all" | "canvas" | "editor" | "studio") {
        out["studio"] = rt.studio.state_for_scope(&scope, canvas_id)?;
    }
    if matches!(kind, "all") {
        out["computer"] = rt
            .computer
            .public_state_for_user(user_id, conv_id, include_shot)?;
    }
    if let Some(lid) = loop_id {
        rt.verify_loop_owner(user_id, lid)?;
        out["customMcp"] = rt.custom_mcp.active_grants_json(user_id, lid);
    }
    Ok(out)
}

fn perform_action(services: &Services, user_id: &str, args: &Value) -> Result<Value, ServiceError> {
    let rt = &services.remote_tools;
    let action = opt_str(args, "action", "action").ok_or_else(|| {
        ServiceError::new("invalid_request", "Provide remote tool 'action'.", false)
    })?;
    let conv_id = opt_str(args, "conversation_id", "conversationId");
    let thread_id = opt_str(args, "thread_id", "threadId");
    let proj_id = opt_str(args, "project_id", "projectId");

    if action.starts_with("computer_") {
        if conv_id.is_some() || thread_id.is_some() || proj_id.is_some() {
            let _ = rt.resolve_owner_scope(user_id, conv_id, thread_id, proj_id)?;
        }
        return rt.computer.handle_action(user_id, conv_id, action, args);
    }

    let scope = rt.resolve_owner_scope(user_id, conv_id, thread_id, proj_id)?;
    if action.starts_with("browser_") {
        rt.browser.action_for_scope(&scope, action, args)
    } else if action.starts_with("artifact_") {
        rt.artifacts.action_for_scope(&scope, action, args)
    } else if action.starts_with("canvas_") || action.starts_with("editor_") {
        rt.studio.action_for_scope(&scope, action, args)
    } else {
        Err(ServiceError::new(
            "invalid_request",
            format!("Unsupported remote tool action '{action}'."),
            false,
        ))
    }
}
