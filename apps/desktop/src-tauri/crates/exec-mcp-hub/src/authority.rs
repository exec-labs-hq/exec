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

pub trait CapabilityAuthority: Send + Sync {
    /// Verify a token from the hello. `None` for an unknown, expired, or revoked one.
    fn verify(&self, token: &str) -> Option<ConversationScope>;

    /// Whether the capability behind `scope` is still good. Checked on every call.
    fn still_valid(&self, scope: &ConversationScope) -> bool;
}
