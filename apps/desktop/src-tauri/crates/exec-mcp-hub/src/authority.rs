//! Who a session is, when it presents a conversation capability.
//!
//! The hub knows only this trait. Whoever embeds it decides what a token is
//! worth, so the hub stays free of any domain type and `user_id` is opaque here.

/// Which orchestration tools a conversation may see and call.
///
/// The embedder decides this when it admits the session, and the hub only
/// compares it: `Member` and `Delegate` are cumulative, and `Readback` is what
/// a finished worker keeps so a repeat of its own result still gets its receipt.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum OrchestrationAccess {
    #[default]
    None,
    Member,
    Delegate,
    Readback,
}

/// A verified conversation: the identity every Loop tool derives its Run from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConversationScope {
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub run_id: Option<String>,
    pub orchestration: OrchestrationAccess,
    /// An opaque id for rechecking this exact capability on every call.
    pub capability_id: String,
}

/// A fixed Canvas turn verified by the daemon's ephemeral capability registry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CanvasScope {
    pub user_id: String,
    pub account_epoch: u64,
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub harness_session_id: String,
    pub capability_id: String,
}

pub trait CapabilityAuthority: Send + Sync {
    fn verify_terminal(&self, _token: &str) -> Option<crate::TerminalScope> {
        None
    }
    fn terminal_for_process(&self, _process_id: u32) -> Option<crate::TerminalScope> {
        None
    }
    fn still_valid_terminal(&self, _scope: &crate::TerminalScope) -> bool {
        false
    }

    /// Production authorities require explicit registration for local callers.
    fn permits_local_user(&self) -> bool {
        false
    }

    fn verify_external(
        &self,
        _request: &exec_mcp_protocol::external::ExternalRequest,
        _token: &str,
    ) -> Option<crate::ExternalScope> {
        None
    }
    /// A verified saved grant can wait for its native account without opening a session.
    fn awaiting_external_native(
        &self,
        _request: &exec_mcp_protocol::external::ExternalRequest,
        _token: &str,
    ) -> bool {
        false
    }
    fn still_valid_external(&self, _scope: &crate::ExternalScope) -> bool {
        false
    }
    /// Must durably fence ownership and enqueue cleanup without blocking socket teardown.
    fn session_ended_external(&self, _scope: &crate::ExternalScope) {}
    /// Real managed children keep their external owner's permission ceiling.
    fn external_policy_for_conversation(
        &self,
        _scope: &ConversationScope,
    ) -> Option<exec_mcp_protocol::external::ExternalPolicy> {
        None
    }
    /// Owned repository and checkout for session binding; Hello hints are not authority.
    fn conversation_metadata(&self, _scope: &ConversationScope) -> Option<(String, String)> {
        None
    }
    fn external_session_for_conversation(&self, _scope: &ConversationScope) -> Option<String> {
        None
    }

    /// Verify a token from the hello. `None` for an unknown, expired, or revoked one.
    fn verify(&self, token: &str) -> Option<ConversationScope>;

    /// Whether the capability behind `scope` is still good. Checked on every call.
    fn still_valid(&self, scope: &ConversationScope) -> bool;

    /// Whether this verified conversation currently controls its Loop Run.
    fn permits_loop_run(&self, scope: &ConversationScope) -> bool;

    /// Whether this managed conversation may use the Canvas extension in its current workspace.
    fn permits_canvas_extension(&self, _scope: &ConversationScope, _writes: bool) -> bool {
        false
    }

    /// How many orchestration messages wait unread for the conversation, or
    /// `None` when it has no inbox. Asked after each successful call, so it must be cheap.
    fn unread_messages(&self, _scope: &ConversationScope) -> Option<u64> {
        None
    }

    fn verify_canvas(&self, _token: &str) -> Option<CanvasScope> {
        None
    }
    fn still_valid_canvas(&self, _scope: &CanvasScope) -> bool {
        false
    }
    fn session_ended_canvas(&self, _scope: &CanvasScope) {}
}

/// Release verified fixed-turn authority even when session setup or I/O fails.
pub(crate) struct CanvasSessionGuard {
    authority: std::sync::Arc<dyn CapabilityAuthority>,
    scope: CanvasScope,
}
impl CanvasSessionGuard {
    pub(crate) fn new(
        principal: &crate::Principal,
        authority: Option<&std::sync::Arc<dyn CapabilityAuthority>>,
    ) -> Option<Self> {
        let crate::Principal::Canvas(scope) = principal else {
            return None;
        };
        Some(Self {
            authority: authority?.clone(),
            scope: scope.clone(),
        })
    }
}
impl Drop for CanvasSessionGuard {
    fn drop(&mut self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            self.authority.session_ended_canvas(&self.scope);
        }));
    }
}
