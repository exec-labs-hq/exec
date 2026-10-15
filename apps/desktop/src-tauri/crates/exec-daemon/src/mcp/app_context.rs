//! Bounds and identity for native calls retained by the existing AppLink owner.
use crate::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
use exec_domain::auth_session::AuthSessionPort;
use exec_mcp_hub::{Principal, SessionMetadata, ToolCall};
use serde_json::Value;
use std::time::Instant;

#[derive(Clone)]
pub(crate) struct TrustedToolCall {
    /// [S9 provider] 1/2: the hub-verified principal for this exact call. Crate-internal, never serialized
    /// (contracts 12.1); `authorize_studio_mcp` rechecks it with `Hub::authorizes` (12.2).
    pub principal: Principal,
    pub context: Option<WireToolContext>,
    pub session: String,
    pub session_revision: Option<u64>,
    pub tool: String,
    pub arguments: Value,
    pub deadline: Instant,
}

impl TrustedToolCall {
    pub(super) fn from_call(
        call: &ToolCall,
        accounts: &dyn AuthSessionPort,
        metadata: Option<SessionMetadata>,
    ) -> Option<Self> {
        if !identity(&call.session) || !identity(&call.call_id) || call.deadline <= Instant::now() {
            return None;
        }
        let session_revision = metadata.as_ref().map(|value| value.revision);
        let context = metadata.and_then(|metadata| {
            accounts
                .current_account()
                .ok()
                .flatten()
                .map(|account| WireToolContext {
                    call_id: call.call_id.clone(),
                    account: WireToolAccount {
                        user_id: account.user_id,
                        epoch: account.epoch,
                    },
                    workspace_path: metadata.workspace_path,
                    principal: match &call.principal {
                        Principal::LocalUser => WireToolPrincipal::LocalUser,
                        Principal::Conversation(scope) => WireToolPrincipal::Conversation {
                            user_id: scope.user_id.clone(),
                            thread_id: scope.thread_id.clone(),
                            conversation_id: scope.conversation_id.clone(),
                            run_id: scope.run_id.clone(),
                            capability_id: scope.capability_id.clone(),
                        },
                        Principal::Canvas(scope) => WireToolPrincipal::Canvas {
                            user_id: scope.user_id.clone(),
                            account_epoch: scope.account_epoch,
                            thread_id: scope.thread_id.clone(),
                            project_id: scope.project_id.clone(),
                            run_id: scope.run_id.clone(),
                            harness_session_id: scope.harness_session_id.clone(),
                            capability_id: scope.capability_id.clone(),
                        },
                    },
                })
        });
        if context
            .as_ref()
            .is_some_and(|context| !context.valid_for(&call.call_id))
            || (call.tool.starts_with("canvas_") || matches!(call.principal, Principal::Canvas(_)))
                && context.is_none()
        {
            return None;
        }
        Some(Self {
            principal: call.principal.clone(), // [S9 provider] 2/2
            session_revision: context.as_ref().and(session_revision),
            context,
            session: call.session.clone(),
            tool: call.tool.clone(),
            arguments: call.arguments.clone(),
            deadline: call.deadline,
        })
    }
}

fn identity(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 512
}
