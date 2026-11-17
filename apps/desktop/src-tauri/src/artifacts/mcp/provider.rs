//! MCP `ToolProvider` entrypoint for Exec Artifacts (`artifact_*`).
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome, ToolOutput};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::handlers::{execute, to_tool_error};
use super::schemas::{descriptors, INSTRUCTIONS};
use crate::artifacts::files::ArtifactGrant;
use crate::artifacts::state::ArtifactState;

pub struct ArtifactTools {
    app: AppHandle,
}

impl ArtifactTools {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    pub fn catalog(&self) -> Vec<ToolDescriptor> {
        descriptors()
    }

    pub fn instructions(&self) -> Option<String> {
        Some(INSTRUCTIONS.to_owned())
    }

    pub fn call_with_context(
        &self,
        _session: &str,
        context: Option<&WireToolContext>,
        tool: &str,
        arguments: Value,
        _timeout: Duration,
    ) -> ToolOutcome {
        let Some(args) = arguments.as_object() else {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Tool arguments must be an object.",
            ));
        };
        let _authority =
            crate::mcp_effect::enter(&self.app, context, crate::mcp_effect::capture())?;
        let state = self.state()?;
        let mut grant = resolve_grant(&state, context).map_err(to_tool_error)?;
        if let Some(WireToolContext {
            principal:
                WireToolPrincipal::ExternalClient { workspace_path, .. }
                | WireToolPrincipal::Terminal { workspace_path, .. },
            ..
        }) = context
        {
            if grant.worktree != std::path::Path::new(workspace_path) {
                return Err(ToolError::new(
                    ErrorCode::NotAllowed,
                    "This session's access is not valid.",
                ));
            }
        }
        if let Some(WireToolContext {
            principal: WireToolPrincipal::Terminal { workspace_path, .. },
            ..
        }) = context
        {
            grant.roots = vec![workspace_path.clone()];
        }
        let result = execute(&self.app, &grant, tool, args);
        crate::mcp_effect::check().map_err(to_tool_error)?;
        result.map(ToolOutput::from).map_err(to_tool_error)
    }

    fn state(&self) -> Result<Arc<ArtifactState>, ToolError> {
        self.app
            .try_state::<Arc<ArtifactState>>()
            .map(|s| s.inner().clone())
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::ProviderUnavailable,
                    "The Exec app is not open. Open Exec, then try again.",
                )
            })
    }
}

/// The grant for the thread of a verified tool caller.
pub(crate) fn resolve_grant(
    state: &Arc<ArtifactState>,
    context: Option<&WireToolContext>,
) -> Result<ArtifactGrant, ServiceError> {
    let thread_id = context.and_then(|ctx| match &ctx.principal {
        WireToolPrincipal::Conversation { thread_id, .. } => Some(thread_id.as_str()),
        WireToolPrincipal::Canvas { thread_id, .. }
        | WireToolPrincipal::Terminal { thread_id, .. }
        | WireToolPrincipal::ExternalClient { thread_id, .. } => Some(thread_id.as_str()),
        WireToolPrincipal::LocalUser => None,
    });
    let conversation_id = context.and_then(|ctx| match &ctx.principal {
        WireToolPrincipal::Conversation {
            conversation_id, ..
        } => Some(conversation_id.as_str()),
        _ => None,
    });
    let workspace_path = context.and_then(|ctx| ctx.workspace_path.as_deref());
    state.authorize_thread_blocking(thread_id, conversation_id, workspace_path)
}
