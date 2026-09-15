use serde::Serialize;

use crate::reliability::ServiceError;

// ---------------------------------------------------------------------------
// Reason codes
// ---------------------------------------------------------------------------

/// The complete, closed set of failure detail that crosses to the renderer.
///
/// Never a path, never an OS error string, never a parser message, never a
/// fragment of a transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSessionReason {
    /// A provider's session directory is missing or unreadable.
    SourceUnavailable,
    /// The operating system refused to read a provider directory or file.
    SourcePermissionDenied,
    /// The file backing a row changed or disappeared since it was indexed.
    SourceChanged,
    /// A provider's file layout no longer matches its reviewed adapter.
    SourceFormatChanged,
    /// A bound was reached. Results are correct but incomplete.
    SourceLimited,
    /// The active repository could not be identified.
    RepositoryUnavailable,
    /// The working copy the session ran in no longer exists.
    WorkingCopyUnavailable,
    /// This provider has no reviewed resume contract.
    ResumeUnsupported,
    /// The chosen continuation destination cannot accept this work.
    DestinationUnavailable,
    /// The snapshot behind a cursor or an id has been replaced.
    CatalogChanged,
    /// A bounded deadline expired.
    TimedOut,
    /// A defect. Deliberately opaque.
    Internal,
}

/// Namespace for every `ServiceError.code` this feature returns.
pub const AGENT_SESSION_ERROR_PREFIX: &str = "agent_session.";

/// Build a user-safe error whose `code` is the reason.
///
/// This mirrors `terminal_agents::agent_error`: `code` is already the stable,
/// closed-set, machine-readable name for what kind of failure this is, and a
/// second parallel token is how two fields drift apart. Real copy is composed
/// in `ui/console/agent-sessions/agent-session-copy.ts`.
pub fn session_error(reason: AgentSessionReason) -> ServiceError {
    let code = match reason {
        AgentSessionReason::SourceUnavailable => "source_unavailable",
        AgentSessionReason::SourcePermissionDenied => "source_permission_denied",
        AgentSessionReason::SourceChanged => "source_changed",
        AgentSessionReason::SourceFormatChanged => "source_format_changed",
        AgentSessionReason::SourceLimited => "source_limited",
        AgentSessionReason::RepositoryUnavailable => "repository_unavailable",
        AgentSessionReason::WorkingCopyUnavailable => "working_copy_unavailable",
        AgentSessionReason::ResumeUnsupported => "resume_unsupported",
        AgentSessionReason::DestinationUnavailable => "destination_unavailable",
        AgentSessionReason::CatalogChanged => "catalog_changed",
        AgentSessionReason::TimedOut => "timed_out",
        AgentSessionReason::Internal => "internal",
    };
    ServiceError::new(
        format!("{}{}", super::AGENT_SESSION_ERROR_PREFIX, code),
        "This agent session is not available.",
        false,
    )
}
