use serde::Serialize;

use super::{AgentExperience, AgentSessionReason, ResumeAvailability, RowOrigin};

// ---------------------------------------------------------------------------
// Renderer projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionSummary {
    /// The only handle the renderer ever holds for a session.
    pub id: String,
    pub origin: RowOrigin,
    pub experience: AgentExperience,
    /// Stable agent key for icon and label lookup. Never a path or a program.
    pub agent_id: String,
    pub title: String,
    /// Seconds since the Unix epoch. Formatting belongs to the renderer.
    pub updated_at: i64,
    pub resume: ResumeAvailability,
    pub resume_reason: Option<AgentSessionReason>,
    /// Present only when the session's working copy is not the active one.
    pub working_copy_label: Option<String>,
    pub can_continue: bool,
    pub stale: bool,
}

/// The state of one repository's catalog, as the renderer sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogStatus {
    /// Nothing has been scanned yet for this repository.
    Uninitialized,
    Ready,
    Empty,
    /// Usable, but at least one provider failed or was truncated.
    Partial,
    /// Nothing could be read and there was no earlier snapshot to keep.
    Failed,
    /// The requested generation no longer exists. Reload from page one.
    Changed,
}

/// What a checked integration contributed to one product surface.
///
/// Absence is never represented as zero. A source that cannot safely yield
/// history remains visible with one of these states instead of becoming a fake
/// empty session or a silently missing usage row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageState {
    Ready,
    NoLocalHistory,
    NoRecentActivity,
    NoMatchingProject,
    UnsupportedHistory,
    UnsupportedVersion,
    PermissionNeeded,
    Partial,
    Limited,
    TimedOut,
    Unavailable,
}

/// Renderer-safe evidence summary for one enabled integration.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationCoverage {
    pub integration_id: String,
    pub display_name: String,
    pub state: CoverageState,
    pub records_examined: u64,
    pub records_admitted: u64,
    pub records_omitted: u64,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionCatalogPage {
    pub repository_id: String,
    pub generation: u64,
    pub status: CatalogStatus,
    pub rows: Vec<AgentSessionSummary>,
    /// Exactly one result for each currently enabled integration.
    pub coverage: Vec<IntegrationCoverage>,
    pub next_cursor: Option<String>,
    /// When this snapshot was built, in seconds since the Unix epoch.
    pub updated_at: Option<i64>,
    pub reason: Option<AgentSessionReason>,
    /// Total rows in the snapshot, so the surface can say "showing N of M".
    pub total: usize,
}

/// What the renderer needs after a session resume is admitted.
///
/// Every Agent sessions row opens through a native terminal ticket. No path,
/// program, argv, working directory, chat conversation, or imported history
/// enters the renderer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentSessionResumeOutcome {
    #[serde(rename_all = "camelCase")]
    Terminal {
        ticket_id: String,
        thread_id: String,
        title: String,
        agent_id: String,
        agent_name: String,
        icon: String,
    },
}

/// A composed continuation, ready for the delivery path its destination uses.
///
/// Note what is not here: the handover text. It stays in native memory and the
/// renderer carries `ticket_id`, which the delivering command redeems -
/// `harness_session_send` for a Managed destination, `pty_write_agent_prompt`
/// for a Terminal one. Returning the text would put the location of somebody's
/// prior session through the least-trusted layer for no purpose, since
/// JavaScript's only role was to hand it straight back.
///
/// `display_text` is what a Managed destination's visible timeline stores,
/// using the separation `harness_session_send` already provides. A Terminal
/// destination has no timeline, so it carries no display text.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentSessionContinueOutcome {
    #[serde(rename_all = "camelCase")]
    Managed {
        /// Where to start the destination session. Validated natively.
        harness_id: String,
        /// Single-use handle to the composed handover.
        ticket_id: String,
        display_text: String,
    },
    #[serde(rename_all = "camelCase")]
    Terminal {
        agent_id: String,
        agent_name: String,
        icon: String,
        ticket_id: String,
    },
}
