use serde::Serialize;

use crate::harness_host::protocol::SessionPhase;

/// Who produced a record. Mirrors the `source` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemSource {
    User,
    Harness,
    Host,
}

impl ItemSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Harness => "harness",
            Self::Host => "host",
        }
    }
}

/// What a record is. Mirrors the `kind` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    UserMessage,
    AssistantMessage,
    Activity,
    ApprovalRequest,
    ApprovalResponse,
    Question,
    Command,
    Usage,
    State,
    Error,
    Summary,
    ArtifactRef,
}

impl ItemKind {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "user_message" => Self::UserMessage,
            "assistant_message" => Self::AssistantMessage,
            "activity" => Self::Activity,
            "approval_request" => Self::ApprovalRequest,
            "approval_response" => Self::ApprovalResponse,
            "question" => Self::Question,
            "command" => Self::Command,
            "usage" => Self::Usage,
            "state" => Self::State,
            "error" => Self::Error,
            "summary" => Self::Summary,
            "artifact_ref" => Self::ArtifactRef,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::UserMessage => "user_message",
            Self::AssistantMessage => "assistant_message",
            Self::Activity => "activity",
            Self::ApprovalRequest => "approval_request",
            Self::ApprovalResponse => "approval_response",
            Self::Question => "question",
            Self::Command => "command",
            Self::Usage => "usage",
            Self::State => "state",
            Self::Error => "error",
            Self::Summary => "summary",
            Self::ArtifactRef => "artifact_ref",
        }
    }

    /// Whether this kind's text belongs in the search index.
    ///
    /// Must stay identical to the `kind IN (...)` filter in the
    /// `conversation_search_source` view; `search_visibility_matches_the_content_view`
    /// fails if the two ever drift.
    pub fn is_searchable(self) -> bool {
        matches!(self, Self::UserMessage | Self::AssistantMessage)
    }
}

/// Where the content came from, independent of who recorded it. Preserved so a
/// later approved consumer can tell a human instruction from generated text.
/// Mirrors the `content_origin` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentOrigin {
    HumanProvided,
    HarnessGenerated,
    RepositoryDerived,
    ExternalAttachment,
    SystemGenerated,
}

impl ContentOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HumanProvided => "human_provided",
            Self::HarnessGenerated => "harness_generated",
            Self::RepositoryDerived => "repository_derived",
            Self::ExternalAttachment => "external_attachment",
            Self::SystemGenerated => "system_generated",
        }
    }
}

/// A conversation's lifecycle. Mirrors the `conversations.state` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationState {
    Creating,
    Ready,
    Working,
    Waiting,
    Idle,
    Failed,
    Closed,
}

impl ConversationState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Creating => "creating",
            Self::Ready => "ready",
            Self::Working => "working",
            Self::Waiting => "waiting",
            Self::Idle => "idle",
            Self::Failed => "failed",
            Self::Closed => "closed",
        }
    }

    pub fn from_session_phase(phase: SessionPhase) -> Self {
        match phase {
            SessionPhase::Creating => Self::Creating,
            SessionPhase::Ready => Self::Ready,
            SessionPhase::Working => Self::Working,
            SessionPhase::Waiting => Self::Waiting,
            SessionPhase::Idle => Self::Idle,
            SessionPhase::Failed => Self::Failed,
            SessionPhase::Closed => Self::Closed,
        }
    }

    /// A live Host attachment can repair only a stale failure recorded after
    /// the attachment succeeded. Terminal live phases are not recoverable.
    pub fn recoverable_from_live_phase(phase: SessionPhase) -> Option<Self> {
        let state = Self::from_session_phase(phase);
        match state {
            Self::Failed | Self::Closed => None,
            _ => Some(state),
        }
    }
}

/// How a turn ended. Mirrors the `terminal_state` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnTerminalState {
    Completed,
    Interrupted,
    Failed,
    Cancelled,
}

impl TurnTerminalState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Interrupted => "interrupted",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

/// Rust-derived truth about terminal assistant output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputDisposition {
    Present,
    Recovered,
    Partial,
    Missing,
    UnverifiedEmpty,
    IntentionallyEmpty,
}

impl OutputDisposition {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Present => "present",
            Self::Recovered => "recovered",
            Self::Partial => "partial",
            Self::Missing => "missing",
            Self::UnverifiedEmpty => "unverified_empty",
            Self::IntentionallyEmpty => "intentionally_empty",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "present" => Some(Self::Present),
            "recovered" => Some(Self::Recovered),
            "partial" => Some(Self::Partial),
            "missing" => Some(Self::Missing),
            "unverified_empty" => Some(Self::UnverifiedEmpty),
            "intentionally_empty" => Some(Self::IntentionallyEmpty),
            _ => None,
        }
    }
}
