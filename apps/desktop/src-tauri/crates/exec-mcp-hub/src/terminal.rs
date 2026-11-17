//! One native-owned terminal process, distinct from managed chats and external connections.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalScope {
    pub user_id: String,
    pub account_epoch: u64,
    pub thread_id: String,
    pub terminal_id: String,
    pub project_id: String,
    pub workspace_path: String,
    pub harness_id: String,
    pub capability_id: String,
    pub expires_at_ms: i64,
}
