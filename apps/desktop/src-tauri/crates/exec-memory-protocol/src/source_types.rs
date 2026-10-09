//! Source coverage, import and synchronization protocol models.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageLevel {
    Complete,
    Partial,
    MetadataOnly,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentLevel {
    Metadata,
    VisibleContent,
    ToolsAndOutput,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceStatusKind {
    Idle,
    Scanning,
    Healthy,
    Partial,
    Degraded,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceCapabilities {
    pub can_capture_future: bool,
    pub can_import_history: bool,
    pub can_choose_content_level: bool,
    pub can_refresh: bool,
    pub can_remove_imported_data: bool,
    pub can_configure_mcp: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SourceMcpConfigResult {
    Configured {
        source_id: String,
        details: Option<String>,
    },
    NeedsUserApproval {
        source_id: String,
        guidance: String,
    },
    Unsupported {
        source_id: String,
        reason: String,
    },
    Failed {
        source_id: String,
        error: String,
    },
}

/// Read-only view of whether an agent already pre-approves Exec memory tools.
///
/// Probed from the agent's own settings without writing them, so opening a
/// source never reconfigures anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SourceMcpToolsStatus {
    /// Every Exec memory tool is pre-approved.
    Configured,
    /// Retired Exec memory tool grants remain in the agent's settings.
    Outdated,
    /// Some Exec memory tools still ask before each use.
    Partial { missing_tools: Vec<String> },
    /// No Exec memory tool is pre-approved.
    NotConfigured,
    /// The agent's settings do not exist on this Mac yet.
    AgentNotInitialized,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceDescriptor {
    pub id: String,
    pub harness_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub content_level: ContentLevel,
    pub status: SourceStatusKind,
    pub coverage: CoverageLevel,
    pub diagnostic_code: Option<String>,
    pub capabilities: SourceCapabilities,
    pub discovered_count: Option<usize>,
    pub imported_count: Option<usize>,
    pub stored_bytes: Option<u64>,
    pub last_checked_at: Option<i64>,
    /// Present only for sources that can configure memory tools.
    #[serde(default)]
    pub mcp_tools: Option<SourceMcpToolsStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportStatus {
    pub source_id: String,
    pub phase: String,
    pub completed_units: Option<usize>,
    pub total_units: Option<usize>,
    pub is_terminal: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncJobStatus {
    Queued,
    Leased,
    Running,
    RetryWait,
    Complete,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceSyncState {
    pub source_id: String,
    pub harness_id: String,
    pub status: SyncJobStatus,
    pub reason: String,
    pub completed_units: Option<usize>,
    pub total_units: Option<usize>,
    pub diagnostic_code: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AggregateSyncStatus {
    pub is_syncing: bool,
    pub active_sources_count: usize,
    pub queued_sources_count: usize,
    pub completed_sources_count: usize,
    pub failed_sources_count: usize,
    pub last_completed_sync_at: Option<i64>,
    pub sources: Vec<SourceSyncState>,
}
