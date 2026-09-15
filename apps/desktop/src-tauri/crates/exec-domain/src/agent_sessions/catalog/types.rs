use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Instant;

use super::super::integrations::EnabledIntegration;
use super::super::types::{
    AgentSessionReason, CatalogRow, CatalogStatus, IntegrationCoverage, RepositoryIdentity,
};

/// One durable Exec conversation, as the catalog needs it.
///
/// Read from Exec's own store. This is not a mirror of provider metadata: every
/// field here is something Exec wrote about a conversation it owns.
#[derive(Debug, Clone)]
pub struct ExecConversationRow {
    pub conversation_id: String,
    pub thread_id: String,
    pub title: String,
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub updated_at: i64,
}

/// One worktree Exec owns in the active repository family.
#[derive(Debug, Clone)]
pub struct ThreadRef {
    pub thread_id: String,
    pub worktree_path: PathBuf,
}

/// The scope a snapshot belongs to.
///
/// The user is half of the key, not context. Keying snapshots by repository
/// alone meant that after an account switch the next reader could be served
/// rows, titles, and continuation sources belonging to the previous account,
/// because the repository id is the same string for both. Authorization is not
/// something a cache may inherit from whoever filled it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SnapshotKey {
    pub user_id: String,
    pub repository_id: String,
}

/// Everything a refresh needs that this module must not read for itself.
///
/// Keeping the store, the window, and every query out of here is what makes the
/// merge and the budgets testable without a database.
pub struct RefreshContext {
    pub key: SnapshotKey,
    pub identity: RepositoryIdentity,
    pub home: PathBuf,
    /// The ordered Settings-derived scope. No scanner infers enablement itself.
    pub enabled_integrations: Vec<EnabledIntegration>,
    pub active_thread_id: Option<String>,
    pub threads: Vec<ThreadRef>,
    pub conversations: Vec<ExecConversationRow>,
    /// True when the store had more conversations than the snapshot may hold.
    pub conversations_truncated: bool,
    /// Curated Terminal agent ids that can actually be launched right now.
    pub launchable_terminal_agents: Vec<String>,
    /// Managed providers whose vendor-native session UI can be resumed in a
    /// central terminal. This keeps a dead Resume action out of the rail.
    pub launchable_managed_resume_providers: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub key: SnapshotKey,
    pub generation: u64,
    pub built_at: i64,
    /// Monotonic build time, used to decide whether a waiting caller's request
    /// was already satisfied. Wall-clock time cannot answer that question.
    pub built_at_instant: Instant,
    pub status: CatalogStatus,
    pub reason: Option<AgentSessionReason>,
    pub rows: Vec<CatalogRow>,
    pub coverage: Vec<IntegrationCoverage>,
    /// The Settings-derived set used to build this snapshot. Kept native-only
    /// so a later Settings edit cannot leave rows or coverage from an old set
    /// visible until a time-based refresh happens.
    pub enabled_integrations: Vec<EnabledIntegration>,
    /// Opaque token to row index. The only way a renderer id becomes a row.
    pub tokens: HashMap<String, usize>,
}

impl Snapshot {
    pub fn row(&self, token: &str) -> Option<&CatalogRow> {
        self.tokens
            .get(token)
            .and_then(|index| self.rows.get(*index))
    }

    pub fn matches_enabled_integrations(&self, integrations: &[EnabledIntegration]) -> bool {
        self.enabled_integrations == integrations
    }
}
