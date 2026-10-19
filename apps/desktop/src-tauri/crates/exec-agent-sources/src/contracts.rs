//! Contracts for built-in agent source adapters.

use std::path::{Path, PathBuf};
use thiserror::Error;

use exec_memory_protocol::types::SourceCapabilities;

use crate::coverage::SourceCoverage;
use crate::cursor::SourceCursor;

#[derive(Error, Debug)]
pub enum SourceError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON parse error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Path policy violation: {0}")]
    PathPolicy(String),

    #[error("Invalid cursor: {0}")]
    InvalidCursor(String),

    #[error("Unsupported schema version: {0}")]
    UnsupportedSchema(String),

    #[error("Corrupt session record at offset {0}: {1}")]
    CorruptRecord(u64, String),

    #[error("File exceeds maximum size limit of {0} bytes: {1}")]
    FileTooLarge(u64, String),

    #[error("Line exceeds maximum size limit of {0} bytes: {1}")]
    LineTooLarge(usize, String),

    #[error("Scan aborted: {0}")]
    ScanAborted(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedTrajectory {
    pub harness_id: String,
    pub native_session_id: String,
    pub project_hint: Option<String>,
    pub workspace_paths: Vec<String>,
    /// Epoch timestamp in milliseconds.
    pub started_at: i64,
    /// Epoch timestamp in milliseconds.
    pub ended_at: Option<i64>,
    pub outcome: String,
    pub coverage: SourceCoverage,
    pub title: String,
    pub events: Vec<NormalizedEvent>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedEvent {
    pub logical_key: String,
    pub sequence: u32,
    /// Epoch timestamp in milliseconds.
    pub occurred_at: i64,
    pub event_kind: String,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub visible_content: Option<String>,
    pub result_summary: Option<String>,
    pub outcome: Option<String>,
    pub metadata_json: Option<String>,
    pub truncated: bool,
}

/// Trait implemented by every built-in agent source adapter.
pub trait SourceAdapter: Send + Sync {
    /// Canonical harness identifier (one of the exact 13).
    fn harness_id(&self) -> &'static str;

    /// Human-facing display name.
    fn display_name(&self) -> &'static str;

    /// Static capabilities declared by this adapter.
    fn capabilities(&self) -> SourceCapabilities;

    /// Probes default directories for presence on this machine.
    fn detect(&self, user_home: &Path) -> Option<PathBuf>;

    /// Configures least-privilege MCP tool permissions if supported by this adapter.
    fn configure_mcp(
        &self,
        _user_home: &Path,
    ) -> Result<exec_memory_protocol::types::SourceMcpConfigResult, SourceError> {
        Ok(
            exec_memory_protocol::types::SourceMcpConfigResult::Unsupported {
                source_id: self.harness_id().to_string(),
                reason: format!(
                    "MCP configuration is not supported for {}",
                    self.display_name()
                ),
            },
        )
    }

    /// Read-only status of Exec memory tools in this agent's settings, if supported.
    fn mcp_tools_status(
        &self,
        _user_home: &Path,
    ) -> Option<exec_memory_protocol::types::SourceMcpToolsStatus> {
        None
    }

    /// Incrementally scans session data starting from the given cursor.
    fn scan_incremental(
        &self,
        root: &Path,
        cursor: Option<&SourceCursor>,
    ) -> Result<(Vec<NormalizedTrajectory>, Option<SourceCursor>), SourceError> {
        let mut trajectories = Vec::new();
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        let new_cursor = self.scan_streaming(root, cursor, &cancelled, &mut |traj| {
            trajectories.push(traj);
            Ok(())
        })?;
        Ok((trajectories, new_cursor))
    }

    /// Incrementally scans session data, streaming parsed trajectories to a callback.
    fn scan_streaming(
        &self,
        root: &Path,
        cursor: Option<&SourceCursor>,
        cancelled: &std::sync::atomic::AtomicBool,
        on_trajectory: &mut dyn FnMut(NormalizedTrajectory) -> Result<(), SourceError>,
    ) -> Result<Option<SourceCursor>, SourceError>;
}
