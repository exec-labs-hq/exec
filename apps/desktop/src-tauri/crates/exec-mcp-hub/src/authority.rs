//! Who a session is, when it presents a conversation capability.
//!
//! The hub knows only this trait. Whoever embeds it decides what a token is
//! worth, so the hub stays free of any domain type and `user_id` is opaque here.

/// A verified conversation: the identity every Loop tool derives its Run from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConversationScope {
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub run_id: Option<String>,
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
    /// Verify a token from the hello. `None` for an unknown, expired, or revoked one.
    fn verify(&self, token: &str) -> Option<ConversationScope>;

    /// Whether the capability behind `scope` is still good. Checked on every call.
    fn still_valid(&self, scope: &ConversationScope) -> bool;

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
