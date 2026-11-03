use super::{ContentOrigin, ItemKind, ItemSource, TurnTerminalState};
use crate::store::db_error;

/// One native terminal fact. The source key makes restart reconciliation idempotent.
#[derive(Debug, Clone)]
pub struct TurnSettlement<'a> {
    pub turn_id: &'a str,
    pub terminal_source_key: &'a str,
    pub terminal_state: TurnTerminalState,
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeReconciliationPlan {
    pub mode: String,
    pub native_turn_id: Option<String>,
}

/// Why a ledger write was refused.
///
/// Typed rather than a string because callers act differently on each case: the
/// bridge spills an oversize payload to an artifact, drops a stale session's
/// event, and surfaces only a genuine database fault as a user-visible failure.
#[derive(Debug)]
pub enum LedgerError {
    /// No such conversation for this user. After a restart this is the normal
    /// outcome for an event from a session that no longer exists.
    UnknownConversation,
    /// The conversation exists but is owned by another user.
    NotOwned,
    /// An existing chat UUID names a different immutable creation request.
    CreationRequestConflict,
    /// Content exceeds the ledger's row limits; store an artifact instead.
    TooLarge {
        field: &'static str,
        bytes: usize,
    },
    /// The event is attributable to one binding and cannot be projected.
    InvalidEvent(String),
    Database(String),
}

impl std::fmt::Display for LedgerError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownConversation => write!(formatter, "unknown conversation"),
            Self::NotOwned => write!(formatter, "conversation belongs to another user"),
            Self::CreationRequestConflict => write!(
                formatter,
                "chat creation request conflicts with an earlier request"
            ),
            Self::TooLarge { field, bytes } => {
                write!(formatter, "{field} is {bytes} bytes, over the ledger limit")
            }
            Self::InvalidEvent(message) => write!(formatter, "{message}"),
            Self::Database(message) => write!(formatter, "{message}"),
        }
    }
}

impl LedgerError {
    /// A stable, content-free reason for a durable quarantine diagnostic.
    ///
    /// This is persisted, so it must never carry user or model content. The
    /// variant name plus bounded structural fields (a static field label, a
    /// byte count) are safe. `InvalidEvent` messages are developer-authored and
    /// any interpolated `serde_json` error reports a position, not a value, so
    /// they are safe too; the reason is still bounded defensively.
    pub fn diagnostic_reason(&self) -> String {
        let reason = match self {
            Self::UnknownConversation => "unknown_conversation".to_owned(),
            Self::NotOwned => "not_owned".to_owned(),
            Self::CreationRequestConflict => "creation_request_conflict".to_owned(),
            Self::TooLarge { field, bytes } => format!("too_large:{field}:{bytes}"),
            Self::InvalidEvent(message) => format!("invalid_event:{message}"),
            Self::Database(_) => "database".to_owned(),
        };
        reason.chars().take(240).collect()
    }
}

impl From<rusqlite::Error> for LedgerError {
    fn from(error: rusqlite::Error) -> Self {
        if matches!(
            error,
            rusqlite::Error::SqliteFailure(failure, _)
                if failure.code == rusqlite::ErrorCode::ConstraintViolation
        ) {
            return Self::InvalidEvent("harness event violates the ledger contract".into());
        }
        Self::Database(db_error(error))
    }
}

/// One new harness-bound conversation in a thread.
#[derive(Debug, Clone)]
pub struct NewConversationBinding<'a> {
    pub id: &'a str,
    pub thread_id: &'a str,
    pub user_id: &'a str,
    pub title: &'a str,
    pub title_source: &'a str,
    pub harness_id: &'a str,
    pub selected_model_id: Option<&'a str>,
    pub adapter_version: Option<&'a str>,
    pub transcript_protocol: &'a str,
    pub now: i64,
}

/// One successful native binding handoff. Named fields keep capability and
/// generation values from being accidentally transposed at call sites.
#[derive(Debug, Clone)]
pub struct BindNativeSession<'a> {
    pub user_id: &'a str,
    pub conversation_id: &'a str,
    pub native_session_id: Option<&'a str>,
    pub selected_model_id: Option<&'a str>,
    pub adapter_version: Option<&'a str>,
    pub binding_generation: i64,
    pub terminal_assistant_contract: &'a str,
    pub native_reconciliation: &'a str,
    pub now: i64,
}

/// One canonical history record to append.
#[derive(Debug, Clone)]
pub struct AppendItem<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub source: ItemSource,
    pub kind: ItemKind,
    /// Vendor event identity when the protocol supplies one, or an adapter's
    /// stable fingerprint. Present values make replay idempotent.
    pub native_event_id: Option<&'a str>,
    pub turn_id: Option<&'a str>,
    pub parent_item_id: Option<&'a str>,
    pub content_origin: ContentOrigin,
    pub rights_basis: &'a str,
    pub text_content: Option<&'a str>,
    pub payload_json: Option<&'a str>,
    pub now: i64,
}

/// One complete current-state snapshot for a V2 logical transcript item.
///
/// This is deliberately not a patch. A higher revision replaces every mutable
/// field so a missed intermediate update cannot leave mixed-version state.
#[derive(Debug, Clone)]
pub struct ItemMutation<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub canonical_key: &'a str,
    pub turn_id: Option<&'a str>,
    pub parent_item_id: Option<&'a str>,
    pub source: ItemSource,
    pub kind: ItemKind,
    pub semantic_type: &'a str,
    pub revision: i64,
    pub normalized_status: Option<&'a str>,
    pub native_status: Option<&'a str>,
    pub content_origin: ContentOrigin,
    pub rights_basis: &'a str,
    pub text_content: Option<&'a str>,
    pub payload_json: Option<&'a str>,
    pub recovered: bool,
    pub post_settlement: bool,
    pub now: i64,
}

/// Result of applying one complete current-state snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpsertResult {
    Inserted { item_id: String, sequence: i64 },
    Updated { item_id: String, sequence: i64 },
    Duplicate { item_id: String, sequence: i64 },
    Stale { item_id: String, sequence: i64 },
    ConflictKeptCurrent { item_id: String, sequence: i64 },
}

/// What an append did. `Deduplicated` is a success: the event was already
/// durable, so a replay after a restart is a no-op rather than a second item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppendOutcome {
    Appended { item_id: String, sequence: i64 },
    Deduplicated { item_id: String, sequence: i64 },
}

impl AppendOutcome {
    pub fn item_id(&self) -> &str {
        match self {
            Self::Appended { item_id, .. } | Self::Deduplicated { item_id, .. } => item_id,
        }
    }

    pub fn sequence(&self) -> i64 {
        match self {
            Self::Appended { sequence, .. } | Self::Deduplicated { sequence, .. } => *sequence,
        }
    }

    pub fn is_duplicate(&self) -> bool {
        matches!(self, Self::Deduplicated { .. })
    }
}
