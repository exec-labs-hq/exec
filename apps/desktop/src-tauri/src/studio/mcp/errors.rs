//! MCP error publication for Canvas tools. Native copy is fixed here: no host text, path or arbitrary field
//! is forwarded. Lease-conflict details are published ONLY after the retained call, current hub principal,
//! account and project authority have been rechecked (contracts 12.1); stale authority exposes nothing.
use std::future::Future;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::json;

use crate::studio::{
    deadline::Deadline,
    host::{
        invalid_reason::{next_step, NextStep},
        CallFailure,
    },
};

pub(super) fn tool(error: &ServiceError) -> ToolError {
    match error.code.as_str() {
        "not_found" => ToolError::new(ErrorCode::NotFound, "That canvas item was not found."),
        "invalid_arguments" | "invalid_request" => {
            // A reason is repeated only when native produced it from its closed list, and it carries its
            // own next step. Anything else gets the generic copy and the schema step.
            let (what, step) = match next_step(&error.message) {
                Some(step) => (error.message.as_str(), step),
                None => ("The canvas request is not valid.", NextStep::Schema),
            };
            ToolError::new(
                ErrorCode::InvalidArguments,
                format!("{what} {}", step.copy()),
            )
        }
        "model_not_allowed" => ToolError::new(
            ErrorCode::InvalidArguments,
            "That image model is not available. Call canvas_models to list available models.",
        ),
        "agent_busy" => ToolError::new(ErrorCode::Busy, "The agent is still editing the timeline.")
            .with_details(json!({"reason": "agent_busy"})),
        "busy" | "concurrency_limited" => {
            let msg = if error.message == crate::studio::video::helper_call::BUSY_RENDER_MESSAGE {
                crate::studio::video::helper_call::BUSY_RENDER_MESSAGE
            } else {
                "The canvas is busy. Wait a few seconds, then call again."
            };
            ToolError::new(ErrorCode::Busy, msg)
        }
        "timeout" => ToolError::new(ErrorCode::Timeout, "The canvas did not finish in time."),
        "cancelled" => ToolError::new(ErrorCode::Cancelled, "The operation was cancelled."),
        "not_enough_memory" => ToolError::new(
            ErrorCode::ToolFailed,
            "Not enough free memory to render. Close other apps and try again.",
        )
        .with_details(json!({"reason": "not_enough_memory"})),
        "engine_unavailable" => ToolError::new(
            ErrorCode::ProviderUnavailable,
            "Media processing is unavailable in this build.",
        ),
        "unavailable"
        | "provider_unavailable"
        | "cloud_unavailable"
        | "session_refreshing"
        | "account_changed" => ToolError::new(
            ErrorCode::ProviderUnavailable,
            "The canvas is reconnecting. Try again shortly.",
        ),
        "budget_exceeded" => ToolError::new(
            ErrorCode::ToolFailed,
            "Your image generation limit has been reached.",
        ),
        "provider_rejected" => ToolError::new(
            ErrorCode::ToolFailed,
            "The image model declined this prompt. Revise the prompt and try again.",
        ),
        "too_large" => ToolError::new(ErrorCode::ToolFailed, "That canvas result is too large.")
            .with_details(json!({"reason": "too_large"})),
        "stale_revision" => ToolError::new(
            ErrorCode::Conflict,
            "This Canvas changed. Read it again with canvas_call and read_drawing.",
        ),
        "conflict" => ToolError::new(
            ErrorCode::ToolFailed,
            "This canvas changed on disk. Ask the person which version to keep.",
        ),
        "not_allowed" | "signed_out" | "forbidden" | "read_only" => not_allowed(),
        _ => ToolError::new(
            ErrorCode::Internal,
            "The canvas could not complete this operation.",
        ),
    }
}

pub(super) fn not_allowed() -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
}

/// Rechecks FIRST, for every failure (not only conflicts), so a revoked call learns nothing about the
/// project, its holders or why the host refused. `recheck` is the same daemon authorization the success
/// path uses; a failed recheck is mapped by `tool` with no private context.
pub(super) async fn publish<R, Fut>(
    failure: CallFailure,
    deadline: Deadline,
    recheck: R,
) -> ToolError
where
    R: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    if let Err(stale) = recheck(deadline).await {
        return match stale.code.as_str() {
            "timeout" | "unavailable" => tool(&stale),
            _ => not_allowed(),
        };
    }
    let CallFailure { error, conflict } = failure;
    let published = tool(&error);
    match conflict {
        Some(conflict) if error.code == "busy" => published.with_details(conflict.to_details()),
        _ => published,
    }
}

#[cfg(test)]
#[path = "errors_tests.rs"]
mod tests;
