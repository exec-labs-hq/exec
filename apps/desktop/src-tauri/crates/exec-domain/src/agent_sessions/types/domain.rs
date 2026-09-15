use std::path::PathBuf;

use serde::Serialize;

use super::AgentSessionReason;

// ---------------------------------------------------------------------------
// Domain
// ---------------------------------------------------------------------------

/// Which Exec experience reopens a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentExperience {
    /// Reopens in the Exec chat UI through a Harness Host adapter.
    Managed,
    /// Reopens as a vendor CLI in a central Terminal tab.
    Terminal,
}

/// Where a row came from.
///
/// This distinction is the fix for the regression that replacing the
/// Conversations list would otherwise have caused. A conversation Exec owns is
/// one row whatever provider sessions sit under it, and it stays listed even
/// when its provider keeps no files, its worktree is gone, or its provider scan
/// failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RowOrigin {
    /// A durable Exec conversation, optionally joined to a provider session.
    Exec,
    /// A provider session Exec has never opened.
    Provider,
}

/// Whether the row can be reopened, and if not, why not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeAvailability {
    Available,
    Unavailable,
}

/// A file's identity, as cheap as `stat` and as strong as this needs to be.
///
/// Device and inode are what make this an identity rather than a guess: a file
/// swapped underneath a path changes them even when size and modification time
/// are forged to match.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileFingerprint {
    pub device: u64,
    pub inode: u64,
    pub size: u64,
    pub modified_ms: i64,
}

/// Canonical identity of a repository family.
///
/// Deliberately not a path. On macOS, path comparison is wrong twice: APFS is
/// case-insensitive by default, and it preserves both NFC and NFD spellings of
/// the same name. Two canonical strings can therefore differ while naming one
/// directory. Device and inode cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RepositoryIdentity {
    pub device: u64,
    pub inode: u64,
}

/// One session as the catalog knows it, before projection.
///
/// `source_path` and `recorded_cwd` are private. They never leave this process.
#[derive(Debug, Clone)]
pub struct CatalogRow {
    /// Process-local opaque token. Unforgeable, snapshot-scoped, not a path.
    pub token: String,
    pub origin: RowOrigin,
    /// The Settings integration that owns this row.
    ///
    /// Unlike `provider_id`, this may be a validated custom terminal-agent id.
    /// It is the renderer-facing identity, so an enabled custom integration is
    /// never relabeled as an internal fallback merely because it has no
    /// reviewed historical source yet.
    pub integration_id: String,
    /// Stable reviewed source-adapter key.
    ///
    /// This stays a compiled-in value because it selects parser and resume
    /// behavior. It is intentionally separate from `integration_id`: a custom
    /// integration can be visible without gaining either capability.
    pub provider_id: &'static str,
    pub experience: AgentExperience,
    /// The opaque key needed by the underlying provider to reopen this session.
    ///
    /// It is a provider id for most harnesses. Pi requires its session-file
    /// locator instead, so provider identity is retained separately inside the
    /// native index and never projected to the renderer.
    pub native_session_id: Option<String>,
    /// The durable Exec conversation this row is, when it is one.
    pub conversation_id: Option<String>,
    /// The thread that owns the conversation, or the worktree the session ran
    /// in, when Exec has a thread for it.
    pub thread_id: Option<String>,
    pub source_path: Option<PathBuf>,
    /// The directory this session ran in, as its own transcript recorded it.
    ///
    /// Private, like `source_path`. It reaches a continuation handover and
    /// nowhere else: the renderer receives `working_copy_label`, which is a
    /// directory name, never a path.
    pub recorded_cwd: Option<PathBuf>,
    pub source_fingerprint: Option<FileFingerprint>,
    pub title: String,
    pub updated_at: i64,
    pub resume: ResumeAvailability,
    pub resume_reason: Option<AgentSessionReason>,
    /// Directory name of the working copy, when it differs from the active one.
    ///
    /// Absent means "the worktree you are looking at". Present means resuming
    /// this row will modify a different checkout, which is not a detail.
    pub working_copy_label: Option<String>,
    /// True when this row's provider failed during the last refresh and the
    /// row was carried forward from an earlier one.
    pub stale: bool,
}
