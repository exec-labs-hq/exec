//! The durable worktree conversation ledger.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L1, L2).
//! Technical PRD: `planning/technical-prds/2026-07-30-worktree-conversation-ledger.md`.
//! Decision: `planning/decisions/2026-07-30-ledger-projection-strategy.md`.
//!
//! Schema lives in `migrations::MIGRATION_V1`. This module owns the *only*
//! sanctioned write path into it. Nothing outside here may insert a
//! `conversation_items` row, because the invariants that make the ledger
//! trustworthy only hold when one transaction does all of the work together:
//!
//! - the per-conversation sequence is gapless and allocated under a write lock,
//! - a re-delivered native event resolves to the item it already produced,
//! - the search index and its content view never disagree,
//! - the thread's restore pointer advances with the history it points at.
//!
//! The Harness Host never writes SQLite. It emits bounded, redacted events; this
//! module decides what becomes durable. Anything larger than the limits below is
//! rejected rather than silently truncated, because a half-stored transcript is
//! worse than a caller that has to spill to the artifact store.
//!
//! ## Callers
//!
//! The ledger lands, fully under test, before the code that uses it: the Harness
//! Host bridge appends native events and the workspace restores a thread's last
//! active conversation.  L3 intentionally discards pre-Harness-Host development
//! history rather than backfilling it.  The API opts out of dead-code warnings as
//! a whole rather than sprinkling per-item attributes that would then need
//! removing.
#![allow(dead_code)]

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{db_error, Store};
use crate::harness_host::protocol::{
    HarnessContentBlockStorageV1, HarnessEvent, HarnessEventEnvelope, HarnessSafeTarget,
    ItemUpsertEvent, SessionPhase, TurnEventStatus,
};

pub(super) mod content_blocks;
#[cfg(test)]
mod schema_contract_tests;
#[cfg(test)]
mod writer_tests;

pub(crate) use content_blocks::LedgerContentBlock;
#[cfg(test)]
use content_blocks::{BlockUpsertResult, LedgerContentBlockStorage};
use content_blocks::{ContentBlockMutation, ContentBlockStorage, SafeTarget};

/// Largest user-visible text one item may hold. Beyond this the caller stores an
/// artifact and appends an `artifact_ref` item instead.
pub(crate) const MAX_TEXT_BYTES: usize = 64 * 1024;
/// Largest structured metadata payload one item may hold. `payload_json` is for
/// bounded, redacted metadata; raw tool output belongs in an artifact.
pub(crate) const MAX_PAYLOAD_BYTES: usize = 16 * 1024;
/// Canonical identities are transport metadata, not content bodies.
pub(crate) const MAX_CANONICAL_KEY_BYTES: usize = 1024;
/// Open semantic labels stay compact enough for indexes and diagnostics.
pub(crate) const MAX_SEMANTIC_LABEL_BYTES: usize = 256;

/// Who produced a record. Mirrors the `source` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ItemSource {
    User,
    Harness,
    Host,
}

impl ItemSource {
    pub(crate) fn as_str(self) -> &'static str {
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
pub(crate) enum ItemKind {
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
    fn from_str(value: &str) -> Option<Self> {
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

    pub(crate) fn as_str(self) -> &'static str {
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
    pub(crate) fn is_searchable(self) -> bool {
        matches!(self, Self::UserMessage | Self::AssistantMessage)
    }
}

/// Where the content came from, independent of who recorded it. Preserved so a
/// later approved consumer can tell a human instruction from generated text.
/// Mirrors the `content_origin` CHECK constraint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ContentOrigin {
    HumanProvided,
    HarnessGenerated,
    RepositoryDerived,
    ExternalAttachment,
    SystemGenerated,
}

impl ContentOrigin {
    pub(crate) fn as_str(self) -> &'static str {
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
pub(crate) enum ConversationState {
    Creating,
    Ready,
    Working,
    Waiting,
    Idle,
    Failed,
    Closed,
}

impl ConversationState {
    pub(crate) fn as_str(self) -> &'static str {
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

    pub(crate) fn from_session_phase(phase: SessionPhase) -> Self {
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
    pub(crate) fn recoverable_from_live_phase(phase: SessionPhase) -> Option<Self> {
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
pub(crate) enum TurnTerminalState {
    Completed,
    Interrupted,
    Failed,
    Cancelled,
}

impl TurnTerminalState {
    pub(crate) fn as_str(self) -> &'static str {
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
pub(crate) enum OutputDisposition {
    Present,
    Recovered,
    Partial,
    Missing,
    UnverifiedEmpty,
    IntentionallyEmpty,
}

impl OutputDisposition {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Present => "present",
            Self::Recovered => "recovered",
            Self::Partial => "partial",
            Self::Missing => "missing",
            Self::UnverifiedEmpty => "unverified_empty",
            Self::IntentionallyEmpty => "intentionally_empty",
        }
    }

    fn from_str(value: &str) -> Option<Self> {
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

/// One native terminal fact. The source key makes restart reconciliation idempotent.
#[derive(Debug, Clone)]
pub(crate) struct TurnSettlement<'a> {
    pub turn_id: &'a str,
    pub terminal_source_key: &'a str,
    pub terminal_state: TurnTerminalState,
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NativeReconciliationPlan {
    pub mode: String,
}

/// Why a ledger write was refused.
///
/// Typed rather than a string because callers act differently on each case: the
/// bridge spills an oversize payload to an artifact, drops a stale session's
/// event, and surfaces only a genuine database fault as a user-visible failure.
#[derive(Debug)]
pub(crate) enum LedgerError {
    /// No such conversation for this user. After a restart this is the normal
    /// outcome for an event from a session that no longer exists.
    UnknownConversation,
    /// The conversation exists but is owned by another user.
    NotOwned,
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
            Self::TooLarge { field, bytes } => {
                write!(formatter, "{field} is {bytes} bytes, over the ledger limit")
            }
            Self::InvalidEvent(message) => write!(formatter, "{message}"),
            Self::Database(message) => write!(formatter, "{message}"),
        }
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
pub(crate) struct NewConversationBinding<'a> {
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
pub(crate) struct BindNativeSession<'a> {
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
pub(crate) struct AppendItem<'a> {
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
pub(crate) struct ItemMutation<'a> {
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
pub(crate) enum UpsertResult {
    Inserted { item_id: String, sequence: i64 },
    Updated { item_id: String, sequence: i64 },
    Duplicate { item_id: String, sequence: i64 },
    Stale { item_id: String, sequence: i64 },
    ConflictKeptCurrent { item_id: String, sequence: i64 },
}

/// What an append did. `Deduplicated` is a success: the event was already
/// durable, so a replay after a restart is a no-op rather than a second item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AppendOutcome {
    Appended { item_id: String, sequence: i64 },
    Deduplicated { item_id: String, sequence: i64 },
}

impl AppendOutcome {
    pub(crate) fn item_id(&self) -> &str {
        match self {
            Self::Appended { item_id, .. } | Self::Deduplicated { item_id, .. } => item_id,
        }
    }

    pub(crate) fn sequence(&self) -> i64 {
        match self {
            Self::Appended { sequence, .. } | Self::Deduplicated { sequence, .. } => *sequence,
        }
    }

    pub(crate) fn is_duplicate(&self) -> bool {
        matches!(self, Self::Deduplicated { .. })
    }
}

/// One item as the UI replays it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LedgerItem {
    pub id: String,
    pub sequence: i64,
    pub source: String,
    pub kind: String,
    pub turn_id: Option<String>,
    pub parent_item_id: Option<String>,
    pub text_content: Option<String>,
    pub payload_json: Option<String>,
    pub content_sha256: Option<String>,
    pub created_at: i64,
    pub recovered: bool,
    pub post_settlement: bool,
    pub content_blocks: Vec<LedgerContentBlock>,
    pub content_blocks_truncated: bool,
}

/// One materialized turn projection. Reads never derive output completeness.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LedgerTurn {
    pub id: String,
    pub user_item_id: String,
    pub ordinal: i64,
    pub lifecycle_state: Option<String>,
    pub terminal_state: Option<String>,
    pub terminal_assistant_contract: Option<String>,
    pub output_disposition: Option<String>,
    pub integrity_state: Option<String>,
    pub integrity_code: Option<String>,
    pub settled_at: Option<i64>,
    pub completed_at: Option<i64>,
}

/// A conversation's durable binding, as the workspace needs it to restore.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConversationBinding {
    pub id: String,
    pub thread_id: String,
    pub title: String,
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub selected_model_id: Option<String>,
    pub adapter_version: Option<String>,
    pub transcript_protocol: String,
    pub state: String,
    pub last_sequence: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The durable conversation a thread restores, including the first timeline
/// page needed to paint it without a second database read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ThreadConversationRestore {
    pub binding: ConversationBinding,
    pub items: Vec<LedgerItem>,
    pub turns: Vec<LedgerTurn>,
}

/// The minimal binding the native event path needs to resolve an event without
/// accepting identity data from the child process.
#[derive(Debug, Clone)]
struct HostConversation {
    user_id: String,
}

/// One task turn to open, at the boundary of the user item that started it.
#[derive(Debug, Clone)]
pub(crate) struct NewTurn<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_item_id: &'a str,
    /// Vendor turn identity when the protocol supplies one, so a resumed session
    /// re-announcing a turn does not create a second one.
    pub native_turn_id: Option<&'a str>,
    pub harness_id: &'a str,
    pub model_id: Option<&'a str>,
    pub adapter_version: Option<&'a str>,
    pub now: i64,
}

/// One atomic human boundary: the exact user item and the turn it starts.
#[derive(Debug, Clone)]
pub(crate) struct BeginUserTurn<'a> {
    pub item: AppendItem<'a>,
    pub turn: NewTurn<'a>,
}

/// A private file attached to the user item that opens a turn.
///
/// The byte file is already durable when this reaches the ledger. This writer
/// commits its object row and user-item link in the same transaction as the
/// item and turn, so integrity scans never accept an untracked private file.
#[derive(Debug, Clone)]
pub(crate) struct NewUserAttachment<'a> {
    pub id: &'a str,
    pub link_id: &'a str,
    pub sha256: &'a str,
    pub byte_count: u64,
    pub media_type: &'a str,
    pub storage_path: &'a str,
}

/// One completed turn's execution evidence.
#[derive(Debug, Clone)]
pub(crate) struct NewTurnEvidence<'a> {
    pub id: &'a str,
    pub turn_id: &'a str,
    pub thread_id: &'a str,
    pub git_head_before: Option<&'a str>,
    pub git_head_after: Option<&'a str>,
    pub patch_artifact_id: Option<&'a str>,
    pub verification_artifact_id: Option<&'a str>,
    pub verification_kind: Option<&'a str>,
    pub verification_status: Option<&'a str>,
    pub outcome_source: &'a str,
    pub now: i64,
}

pub(crate) fn content_hash(value: &str) -> String {
    let digest = Sha256::digest(value.as_bytes());
    format!("{digest:x}")
}

impl Store {
    /// Create a harness-bound conversation in `creating` state.
    ///
    /// The binding exists before the native session does, so a crash between the
    /// two leaves a conversation the user can see and recover rather than a
    /// native session nothing points at.
    pub(crate) fn create_conversation_binding(
        &self,
        binding: NewConversationBinding<'_>,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let thread_owner: Option<String> = transaction
            .query_row(
                "SELECT user_id FROM threads \
                 WHERE id = ?1 AND deleted_at IS NULL AND state = 'active'",
                params![binding.thread_id],
                |row| row.get(0),
            )
            .optional()?;
        match thread_owner {
            None => return Err(LedgerError::UnknownConversation),
            Some(owner) if owner != binding.user_id => return Err(LedgerError::NotOwned),
            Some(_) => {}
        }

        transaction.execute(
            "INSERT INTO conversations( \
               id, thread_id, user_id, title, created_at, updated_at, \
               harness_id, selected_model_id, adapter_version, transcript_protocol, \
               state, title_source \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, 'creating', ?10)",
            params![
                binding.id,
                binding.thread_id,
                binding.user_id,
                binding.title,
                binding.now,
                binding.harness_id,
                binding.selected_model_id,
                binding.adapter_version,
                binding.transcript_protocol,
                binding.title_source,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Record the native session a conversation is bound to and mark it ready.
    ///
    /// The harness identity is never touched here: a conversation is bound to one
    /// harness for life.
    ///
    /// A successful bind is also what lifts an earlier quarantine. `binding_state`
    /// is set by [`Self::quarantine_host_conversation`] and this is the only place
    /// that clears it, so the column always describes the live binding rather than
    /// the worst thing that ever happened to the conversation.
    pub(crate) fn bind_native_session(
        &self,
        binding: BindNativeSession<'_>,
    ) -> Result<(), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversations SET \
               native_session_id = ?1, \
               selected_model_id = COALESCE(?2, selected_model_id), \
               adapter_version = COALESCE(?3, adapter_version), \
               binding_generation = ?4, \
               terminal_assistant_contract = ?5, \
               native_reconciliation = ?6, \
               state = 'ready', \
               binding_state = 'active', \
               updated_at = ?7, \
               entity_version = entity_version + 1 \
             WHERE id = ?8 AND user_id = ?9 AND deleted_at IS NULL AND archived_at IS NULL \
               AND EXISTS(SELECT 1 FROM threads WHERE id = conversations.thread_id \
                          AND state = 'active' AND deleted_at IS NULL)",
            params![
                binding.native_session_id,
                binding.selected_model_id,
                binding.adapter_version,
                binding.binding_generation,
                binding.terminal_assistant_contract,
                binding.native_reconciliation,
                binding.now,
                binding.conversation_id,
                binding.user_id
            ],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    pub(crate) fn set_conversation_state(
        &self,
        user_id: &str,
        conversation_id: &str,
        state: ConversationState,
        now: i64,
    ) -> Result<(), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversations SET state = ?1, updated_at = ?2, \
               entity_version = entity_version + 1 \
             WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL",
            params![state.as_str(), now, conversation_id, user_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Save a person-chosen title without changing the conversation's harness
    /// or execution state. `title_source = 'user'` prevents a later generated
    /// first-message label from overwriting the person's explicit choice.
    pub(crate) fn set_conversation_user_title(
        &self,
        user_id: &str,
        conversation_id: &str,
        title: &str,
    ) -> Result<(), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversations SET title = ?1, title_source = 'user', \
               entity_version = entity_version + 1 \
             WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL AND archived_at IS NULL \
               AND EXISTS(SELECT 1 FROM threads WHERE id = conversations.thread_id \
                          AND user_id = ?3 AND state = 'active' AND deleted_at IS NULL)",
            params![title, conversation_id, user_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Repair a stale failed state after the current Host confirms that its
    /// attachment remains live. The `state = 'failed'` predicate prevents this
    /// best-effort repair from overwriting a newer durable phase update.
    pub(crate) fn repair_failed_conversation_state(
        &self,
        user_id: &str,
        conversation_id: &str,
        state: ConversationState,
        now: i64,
    ) -> Result<bool, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversations SET state = ?1, updated_at = ?2, \
               entity_version = entity_version + 1 \
             WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL AND state = 'failed'",
            params![state.as_str(), now, conversation_id, user_id],
        )?;
        Ok(changed == 1)
    }

    /// Mark a Host-addressed conversation failed without trusting the child to
    /// supply an owner identity.
    pub(crate) fn mark_host_conversation_failed(
        &self,
        conversation_id: &str,
        now: i64,
    ) -> Result<(), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversations SET state = 'failed', updated_at = ?1, \
               entity_version = entity_version + 1 \
             WHERE id = ?2 AND deleted_at IS NULL",
            params![now, conversation_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Quarantine one binding and make its active turn visibly incomplete in
    /// the same transaction. Committed transcript rows remain readable.
    pub(crate) fn quarantine_host_conversation(
        &self,
        conversation_id: &str,
        exec_turn_id: Option<&str>,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction()?;
        let changed = transaction.execute(
            "UPDATE conversations SET state='failed', binding_state='quarantined', updated_at=?1, \
               entity_version=entity_version+1 WHERE id=?2 AND deleted_at IS NULL",
            params![now, conversation_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        if let Some(turn_id) = exec_turn_id {
            transaction.execute(
                "UPDATE conversation_turns SET integrity_state='incomplete', \
                   integrity_code='host_session_quarantined', entity_version=entity_version+1 \
                 WHERE id=?1 AND conversation_id=?2",
                params![turn_id, conversation_id],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Append one canonical item.
    ///
    /// This is the single atomic unit of durable history. In one
    /// `BEGIN IMMEDIATE` transaction it deduplicates a replayed native event,
    /// allocates the next sequence, writes the canonical row, maintains the
    /// search index, and advances the thread's restore pointer. A crash at any
    /// point yields zero or one complete item, never a partial one.
    pub(crate) fn append_item(&self, item: AppendItem<'_>) -> Result<AppendOutcome, LedgerError> {
        validate_append_item(&item)?;
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let outcome = append_item_in_transaction(&transaction, &item)?;
        transaction.commit()?;
        Ok(outcome)
    }

    /// Insert or replace one V2 logical item's current state.
    ///
    /// Canonical identity lookup, revision arbitration, sequence allocation,
    /// search maintenance, and turn-integrity marking share one transaction.
    /// No receipt row or historical revision is created.
    pub(crate) fn upsert_current_item(
        &self,
        mutation: ItemMutation<'_>,
    ) -> Result<UpsertResult, LedgerError> {
        let mut mutation = mutation;
        validate_item_mutation(&mutation)?;
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        mutation.post_settlement = mutation
            .turn_id
            .map(|turn_id| turn_is_terminal(&transaction, turn_id))
            .transpose()?
            .unwrap_or(false);
        let payload_sha256 = canonical_item_payload_hash(&mutation)?;
        let result = upsert_current_item_in_transaction(&transaction, &mutation, &payload_sha256)?;
        if mutation.kind == ItemKind::AssistantMessage {
            if let Some(turn_id) = mutation.turn_id {
                recompute_output_disposition(&transaction, turn_id)?;
            }
        }
        transaction.commit()?;
        Ok(result)
    }

    /// Persist one validated event from the Harness Host.
    ///
    /// The host can only address a conversation by its locally generated session
    /// id. Ownership is still resolved from SQLite here rather than trusting the
    /// process or renderer to provide a user id. Streaming deltas deliberately
    /// remain transient: the completed message is the durable record, which
    /// avoids storing an arbitrary number of partial rows for one response.
    pub(crate) fn append_harness_event(
        &self,
        conversation_id: &str,
        envelope: &HarnessEventEnvelope,
        now: i64,
    ) -> Result<(), LedgerError> {
        if matches!(envelope.event, HarnessEvent::MessageDeltaEvent(_)) {
            return Ok(());
        }
        if let HarnessEvent::ItemUpsertEvent(event) = &envelope.event {
            return self.append_item_upsert_event(conversation_id, envelope, event, now);
        }
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<i64> = transaction
            .query_row(
                "SELECT sequence FROM conversation_items \
                 WHERE conversation_id = ?1 AND native_event_id = ?2",
                params![conversation_id, envelope.event_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            transaction.commit()?;
            return Ok(());
        }
        let user_id: String = transaction
            .query_row(
                "SELECT user_id FROM conversations WHERE id = ?1 AND deleted_at IS NULL",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(LedgerError::UnknownConversation)?;
        let payload_json = serde_json::to_string(&envelope.event).map_err(|error| {
            LedgerError::InvalidEvent(format!("could not encode harness event: {error}"))
        })?;
        let was_terminal_before = envelope
            .exec_turn_id
            .as_deref()
            .map(|turn_id| turn_is_terminal(&transaction, turn_id))
            .transpose()?
            .unwrap_or(false);
        let (kind, text_content, content_origin, turn_id) = match &envelope.event {
            HarnessEvent::MessageCompletedEvent(event) => (
                ItemKind::AssistantMessage,
                Some(event.text.as_str()),
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::ActivityEvent(_) => (
                ItemKind::Activity,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::ApprovalRequestEvent(_) => (
                ItemKind::ApprovalRequest,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::QuestionEvent(_) => (
                ItemKind::Question,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::UsageEvent(_) => (
                ItemKind::Usage,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::SessionErrorEvent(_) => {
                set_conversation_state_in_transaction(
                    &transaction,
                    &user_id,
                    conversation_id,
                    ConversationState::Failed,
                    now,
                )?;
                (
                    ItemKind::Error,
                    None,
                    ContentOrigin::SystemGenerated,
                    exact_turn_id_in_transaction(
                        &transaction,
                        conversation_id,
                        envelope.exec_turn_id.as_deref(),
                    )?,
                )
            }
            HarnessEvent::PhaseChangedEvent(event) => {
                set_conversation_state_in_transaction(
                    &transaction,
                    &user_id,
                    conversation_id,
                    ConversationState::from_session_phase(event.phase),
                    now,
                )?;
                (
                    ItemKind::State,
                    None,
                    ContentOrigin::SystemGenerated,
                    optional_exact_turn_id_in_transaction(
                        &transaction,
                        conversation_id,
                        envelope.exec_turn_id.as_deref(),
                    )?,
                )
            }
            HarnessEvent::TurnEvent(event) => {
                let exec_turn_id = exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?
                .expect("exact turn correlation is required");
                let turn_id = match event.status {
                    TurnEventStatus::Started => bind_native_turn_to_exact_turn_in_transaction(
                        &transaction,
                        conversation_id,
                        &exec_turn_id,
                        &event.native_turn_id,
                    )?,
                    TurnEventStatus::Completed
                    | TurnEventStatus::Interrupted
                    | TurnEventStatus::Failed
                    | TurnEventStatus::Cancelled => {
                        bind_native_turn_to_exact_turn_in_transaction(
                            &transaction,
                            conversation_id,
                            &exec_turn_id,
                            &event.native_turn_id,
                        )?;
                        settle_turn_in_transaction(
                            &transaction,
                            &TurnSettlement {
                                turn_id: &exec_turn_id,
                                terminal_source_key: &envelope.event_id,
                                terminal_state: terminal_state_for_event(event.status),
                                now,
                            },
                        )?;
                        Some(exec_turn_id)
                    }
                };
                (
                    ItemKind::State,
                    None,
                    ContentOrigin::SystemGenerated,
                    turn_id,
                )
            }
            HarnessEvent::CommandsChangedEvent(_)
            | HarnessEvent::ModelsChangedEvent(_)
            | HarnessEvent::InventoryChangedEvent(_) => {
                (ItemKind::State, None, ContentOrigin::SystemGenerated, None)
            }
            HarnessEvent::MessageDeltaEvent(_) => unreachable!("deltas return above"),
            HarnessEvent::ItemUpsertEvent(_) => unreachable!("item upserts return above"),
        };
        let outcome = append_item_in_transaction(
            &transaction,
            &AppendItem {
                id: &format!("event:{}", envelope.event_id),
                conversation_id,
                user_id: &user_id,
                source: ItemSource::Harness,
                kind,
                native_event_id: Some(&envelope.event_id),
                turn_id: turn_id.as_deref(),
                parent_item_id: None,
                content_origin,
                rights_basis: "harness_output",
                text_content,
                payload_json: Some(&payload_json),
                now,
            },
        )?;
        if was_terminal_before {
            transaction.execute(
                "UPDATE conversation_items SET post_settlement=1 WHERE id=?1",
                [outcome.item_id()],
            )?;
        }
        if kind == ItemKind::AssistantMessage {
            if let Some(turn_id) = turn_id.as_deref() {
                recompute_output_disposition(&transaction, turn_id)?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    fn append_item_upsert_event(
        &self,
        conversation_id: &str,
        envelope: &HarnessEventEnvelope,
        event: &ItemUpsertEvent,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user_id: String = transaction
            .query_row(
                "SELECT user_id FROM conversations WHERE id=?1 AND deleted_at IS NULL",
                [conversation_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(LedgerError::UnknownConversation)?;
        let turn_id = exact_turn_id_in_transaction(
            &transaction,
            conversation_id,
            envelope.exec_turn_id.as_deref(),
        )?
        .ok_or_else(|| LedgerError::InvalidEvent("item upsert requires an exact turn".into()))?;
        let parent_item_id = event
            .parent_canonical_key
            .as_deref()
            .map(|canonical_key| {
                transaction
                    .query_row(
                        "SELECT conversation_item_id FROM conversation_item_identities \
                         WHERE conversation_id=?1 AND canonical_key=?2",
                        params![conversation_id, canonical_key],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(LedgerError::from)
                    .and_then(|value| {
                        value.ok_or_else(|| {
                            LedgerError::InvalidEvent("item parent has not been committed".into())
                        })
                    })
            })
            .transpose()?;
        let text_content = if event.semantic_type == "assistant.message" {
            let text = event
                .blocks
                .iter()
                .filter_map(|block| match &block.storage {
                    HarnessContentBlockStorageV1::InlineText { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<String>();
            (!text.is_empty()).then_some(text)
        } else {
            None
        };
        let payload_json = serde_json::to_string(&serde_json::json!({
            "kind": "item_upsert",
            "itemId": event.native_item_id,
            "label": event.title,
            "status": event.normalized_status.to_string(),
            "semanticType": event.semantic_type,
        }))
        .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
        let item_id = format!(
            "canonical:{}",
            content_hash(&format!("{conversation_id}:{}", event.canonical_key))
        );
        let normalized_status = event.normalized_status.to_string();
        let mutation = ItemMutation {
            id: &item_id,
            conversation_id,
            user_id: &user_id,
            canonical_key: &event.canonical_key,
            turn_id: Some(&turn_id),
            parent_item_id: parent_item_id.as_deref(),
            source: ItemSource::Harness,
            kind: if event.semantic_type == "assistant.message" {
                ItemKind::AssistantMessage
            } else {
                ItemKind::Activity
            },
            semantic_type: &event.semantic_type,
            revision: event.revision,
            normalized_status: Some(&normalized_status),
            native_status: event.native_status.as_deref(),
            content_origin: ContentOrigin::HarnessGenerated,
            rights_basis: "harness_output",
            text_content: text_content.as_deref(),
            payload_json: Some(&payload_json),
            recovered: event.recovered.unwrap_or(false),
            post_settlement: turn_is_terminal(&transaction, &turn_id)?,
            now,
        };
        validate_item_mutation(&mutation)?;
        let payload_sha256 = canonical_item_upsert_payload_hash(event)?;
        let item_result =
            upsert_current_item_in_transaction(&transaction, &mutation, &payload_sha256)?;
        if matches!(
            item_result,
            UpsertResult::Inserted { .. }
                | UpsertResult::Updated { .. }
                | UpsertResult::Duplicate { .. }
        ) {
            let mut retained = std::collections::HashSet::new();
            for block in &event.blocks {
                retained.insert(block.block_key.as_str());
                let inline_json;
                let target;
                let storage = match &block.storage {
                    HarnessContentBlockStorageV1::InlineText { text } => {
                        ContentBlockStorage::InlineText(text)
                    }
                    HarnessContentBlockStorageV1::InlineJson { value } => {
                        inline_json = serde_json::to_string(value)
                            .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
                        ContentBlockStorage::InlineJson(&inline_json)
                    }
                    HarnessContentBlockStorageV1::Reference { target: value } => {
                        target = safe_target_from_protocol(value)?;
                        ContentBlockStorage::Reference(target)
                    }
                    HarnessContentBlockStorageV1::Artifact {
                        artifact_stream_key,
                    } => ContentBlockStorage::PendingArtifact(artifact_stream_key),
                };
                let metadata_json = block
                    .metadata
                    .as_ref()
                    .map(|value| serde_json::to_string(&value.0))
                    .transpose()
                    .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
                let block_id =
                    content_block_id(conversation_id, &event.canonical_key, &block.block_key);
                content_blocks::upsert_content_block_in_transaction(
                    &transaction,
                    &ContentBlockMutation {
                        id: &block_id,
                        user_id: &user_id,
                        conversation_item_id: &item_id,
                        block_key: &block.block_key,
                        ordinal: block.ordinal,
                        content_model_version: block.content_model_version,
                        semantic_type: &block.semantic_type,
                        relation: block.relation.as_deref(),
                        label: block.label.as_deref(),
                        media_type: block.media_type.as_deref(),
                        revision: block.revision,
                        storage,
                        metadata_json: metadata_json.as_deref(),
                        complete: block.complete,
                        now,
                    },
                )?;
            }
            if !matches!(item_result, UpsertResult::Duplicate { .. }) {
                let mut statement = transaction.prepare(
                    "SELECT id,block_key FROM conversation_item_content_blocks \
                     WHERE conversation_item_id=?1",
                )?;
                let existing = statement
                    .query_map([&item_id], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                drop(statement);
                for (block_id, block_key) in existing {
                    if !retained.contains(block_key.as_str()) {
                        transaction.execute(
                            "DELETE FROM conversation_item_content_blocks WHERE id=?1",
                            [block_id],
                        )?;
                    }
                }
                content_blocks::synchronize_artifact_links(&transaction, &item_id, now)?;
            }
            recompute_output_disposition(&transaction, &turn_id)?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Open a turn at a user item boundary, returning its ordinal.
    ///
    /// Deduplicates on `native_turn_id` for the same reason items do: a resumed
    /// session may re-announce a turn it already started.
    pub(crate) fn begin_turn(&self, turn: NewTurn<'_>) -> Result<i64, LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let ordinal = begin_turn_in_transaction(&transaction, &turn)?;
        transaction.commit()?;
        Ok(ordinal)
    }

    /// Persist a user item and its owning turn in one transaction before any
    /// native harness receives the task.
    pub(crate) fn begin_user_turn(&self, input: BeginUserTurn<'_>) -> Result<i64, LedgerError> {
        self.begin_user_turn_with_attachments(input, &[])
    }

    /// Persist a user item, its owned files, and its turn in one transaction
    /// before any native harness receives the task.
    pub(crate) fn begin_user_turn_with_attachments(
        &self,
        input: BeginUserTurn<'_>,
        attachments: &[NewUserAttachment<'_>],
    ) -> Result<i64, LedgerError> {
        if input.item.id != input.turn.user_item_id
            || input.item.conversation_id != input.turn.conversation_id
            || input.item.turn_id.is_some()
        {
            return Err(LedgerError::Database(
                "user item and turn boundary do not match".into(),
            ));
        }
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        append_item_in_transaction(&transaction, &input.item)?;
        let ordinal = begin_turn_in_transaction(&transaction, &input.turn)?;
        insert_user_attachments_in_transaction(&transaction, &input.item, attachments)?;
        if ordinal == 1 {
            name_conversation_from_first_task(&transaction, &input)?;
        }
        transaction.commit()?;
        Ok(ordinal)
    }

    /// Close a turn. Idempotent: a terminal turn keeps its first outcome, so a
    /// replayed completion cannot rewrite history.
    pub(crate) fn complete_turn(
        &self,
        turn_id: &str,
        terminal_state: TurnTerminalState,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state='finalizing',terminal_state=?1, \
               terminal_source_key=?2,settled_at=?3,completed_at=?3, \
               entity_version = entity_version + 1 \
             WHERE id=?4 AND terminal_state IS NULL",
            params![
                terminal_state.as_str(),
                format!("exec-local:{turn_id}"),
                now,
                turn_id
            ],
        )?;
        if changed == 0 {
            let exists: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_turns WHERE id = ?1)",
                params![turn_id],
                |row| row.get::<_, i64>(0).map(|found| found == 1),
            )?;
            if !exists {
                return Err(LedgerError::UnknownConversation);
            }
        }
        recompute_output_disposition(&transaction, turn_id)?;
        transaction.commit()?;
        Ok(())
    }

    /// Commit one immutable native terminal result and its derived output truth.
    pub(crate) fn settle_turn(&self, settlement: TurnSettlement<'_>) -> Result<(), LedgerError> {
        if settlement.turn_id.is_empty() || settlement.terminal_source_key.is_empty() {
            return Err(LedgerError::InvalidEvent(
                "turn settlement identity must not be empty".into(),
            ));
        }
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        settle_turn_in_transaction(&transaction, &settlement)?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn turn_output_disposition(
        &self,
        turn_id: &str,
    ) -> Result<Option<OutputDisposition>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let value: Option<String> = guard
            .query_row(
                "SELECT output_disposition FROM conversation_turns WHERE id=?1",
                [turn_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        value
            .map(|value| {
                OutputDisposition::from_str(&value).ok_or_else(|| {
                    LedgerError::Database("stored output disposition is invalid".into())
                })
            })
            .transpose()
    }

    /// Enter bounded native catch-up only for a V2 turn and a proven binding.
    pub(crate) fn begin_native_reconciliation(
        &self,
        user_id: &str,
        conversation_id: &str,
        turn_id: &str,
    ) -> Result<NativeReconciliationPlan, LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let candidate: Option<(String, i64, Option<String>)> = transaction
            .query_row(
                "SELECT conversation.native_reconciliation,conversation.binding_generation, \
                        turn.terminal_assistant_contract \
                 FROM conversation_turns AS turn \
                 JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
                 WHERE turn.id=?1 AND conversation.id=?2 AND conversation.user_id=?3 \
                   AND conversation.deleted_at IS NULL",
                params![turn_id, conversation_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((mode, binding_generation, contract)) = candidate else {
            return Err(LedgerError::UnknownConversation);
        };
        if contract.is_none() || binding_generation <= 0 {
            return Err(LedgerError::InvalidEvent(
                "native reconciliation cannot target a legacy turn".into(),
            ));
        }
        if mode == "none" {
            return Err(LedgerError::InvalidEvent(
                "this binding has no authoritative native history".into(),
            ));
        }
        transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state='catching_up', \
               entity_version=entity_version+1 WHERE id=?1",
            [turn_id],
        )?;
        transaction.commit()?;
        Ok(NativeReconciliationPlan { mode })
    }

    pub(crate) fn turns_needing_native_reconciliation(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<String>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let mut statement = guard.prepare(
            "SELECT turn.id FROM conversation_turns AS turn \
             JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
             WHERE conversation.id=?1 AND conversation.user_id=?2 \
               AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
               AND conversation.binding_generation>0 \
               AND conversation.native_reconciliation<>'none' \
               AND turn.terminal_assistant_contract IS NOT NULL \
               AND (turn.terminal_state IS NULL OR turn.output_disposition IN ('missing','partial')) \
             ORDER BY turn.ordinal LIMIT 32",
        )?;
        let rows = statement.query_map(params![conversation_id, user_id], |row| row.get(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub(crate) fn finish_native_reconciliation(
        &self,
        turn_id: &str,
        succeeded: bool,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state=?1, \
               integrity_state=CASE WHEN ?2=1 THEN integrity_state ELSE 'incomplete' END, \
               integrity_code=CASE WHEN ?2=1 THEN integrity_code ELSE 'native_reconciliation_failed' END, \
               entity_version=entity_version+1 \
             WHERE id=?3 AND lifecycle_state='catching_up'",
            params![if succeeded { "finalizing" } else { "failed" }, succeeded as i64, turn_id],
        )?;
        if changed != 1 {
            return Err(LedgerError::InvalidEvent(
                "turn is not awaiting native reconciliation".into(),
            ));
        }
        recompute_output_disposition(&transaction, turn_id)?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn record_turn_evidence(
        &self,
        evidence: NewTurnEvidence<'_>,
    ) -> Result<(), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        guard.execute(
            "INSERT INTO turn_execution_evidence( \
               id, turn_id, thread_id, git_head_before, git_head_after, \
               patch_artifact_id, verification_artifact_id, verification_kind, \
               verification_status, outcome_source, recorded_at \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                evidence.id,
                evidence.turn_id,
                evidence.thread_id,
                evidence.git_head_before,
                evidence.git_head_after,
                evidence.patch_artifact_id,
                evidence.verification_artifact_id,
                evidence.verification_kind,
                evidence.verification_status,
                evidence.outcome_source,
                evidence.now,
            ],
        )?;
        Ok(())
    }

    /// Replay a conversation's history in canonical order.
    ///
    /// `after_sequence` lets a reconnecting UI fetch only what it is missing
    /// instead of the whole transcript.
    pub(crate) fn conversation_timeline(
        &self,
        user_id: &str,
        conversation_id: &str,
        after_sequence: i64,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        conversation_timeline_from_connection(
            &guard,
            user_id,
            conversation_id,
            after_sequence,
            limit,
        )
    }

    /// Read the page immediately before a canonical sequence boundary.
    ///
    /// SQL walks the sequence index backwards and this projection returns the
    /// selected rows in chronological order. Revisions never consume a slot
    /// because V2 stores one row per logical item.
    pub(crate) fn conversation_timeline_before(
        &self,
        user_id: &str,
        conversation_id: &str,
        before_sequence: Option<i64>,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        conversation_timeline_before_from_connection(
            &guard,
            user_id,
            conversation_id,
            before_sequence,
            limit,
        )
    }

    pub(crate) fn conversation_turns(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<LedgerTurn>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        conversation_turns_from_connection(&guard, user_id, conversation_id)
    }

    pub(crate) fn conversation_turns_for_window(
        &self,
        user_id: &str,
        conversation_id: &str,
        items: &[LedgerItem],
    ) -> Result<Vec<LedgerTurn>, LedgerError> {
        let Some(oldest) = items.first().map(|item| item.sequence) else {
            return Ok(Vec::new());
        };
        let newest = items.last().map(|item| item.sequence).unwrap_or(oldest);
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        conversation_turns_for_window_from_connection(
            &guard,
            user_id,
            conversation_id,
            oldest,
            newest,
        )
    }

    pub(crate) fn conversation_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        conversation_binding_from_connection(&guard, user_id, conversation_id)
    }

    /// Resolve a binding only while its thread is still eligible for new work.
    /// Archive close uses the broader binding lookup after changing the thread
    /// to `archiving`; every execution path uses this admission-aware lookup.
    pub(crate) fn active_conversation_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        guard
            .query_row(
                "SELECT conversation.id, conversation.thread_id, conversation.title, \
                        conversation.harness_id, conversation.native_session_id, \
                        conversation.selected_model_id, conversation.adapter_version, \
                        conversation.transcript_protocol, conversation.state, \
                        conversation.last_sequence, conversation.created_at, \
                        conversation.updated_at \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.deleted_at IS NULL \
                   AND thread.state = 'active'",
                params![conversation_id, user_id],
                binding_from_row,
            )
            .optional()
            .map_err(Into::into)
    }

    /// List every live conversation owned by one thread. Archive callers use
    /// this only after the thread is no longer admissible for new work, then
    /// close each returned session before removing its execution directory.
    pub(crate) fn conversation_ids_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<String>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let mut statement = guard.prepare(
            "SELECT conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             WHERE conversation.thread_id = ?1 AND conversation.user_id = ?2 \
               AND conversation.deleted_at IS NULL \
               AND thread.user_id = ?2 AND thread.deleted_at IS NULL \
             ORDER BY conversation.id ASC",
        )?;
        let conversation_ids = statement
            .query_map(params![thread_id, user_id], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(Into::into);
        conversation_ids
    }

    /// Archive one standalone Task without deleting its shared Task scope or
    /// transcript history. Archive and deletion deliberately have separate
    /// markers so lifecycle retention cannot physically purge an archive.
    pub(crate) fn archive_task_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let thread_id: Option<String> = transaction
            .query_row(
                "SELECT thread.id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.kind = 'task' \
                   AND thread.state = 'active' AND thread.deleted_at IS NULL",
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(thread_id) = thread_id else {
            return Err(LedgerError::UnknownConversation);
        };
        let changed = transaction.execute(
            "UPDATE conversations SET archived_at = ?1, state = 'closed', updated_at = ?1, \
                 entity_version = entity_version + 1 \
             WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL AND archived_at IS NULL",
            params![now, conversation_id, user_id],
        )?;
        if changed != 1 {
            return Err(LedgerError::UnknownConversation);
        }
        transaction.execute(
            "UPDATE threads SET last_active_conversation_id = NULL \
             WHERE id = ?1 AND user_id = ?2 AND last_active_conversation_id = ?3",
            params![thread_id, user_id, conversation_id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    fn conversation_binding_for_host(
        &self,
        conversation_id: &str,
    ) -> Result<Option<HostConversation>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        guard
            .query_row(
                "SELECT user_id FROM conversations \
                 WHERE id = ?1 AND deleted_at IS NULL AND archived_at IS NULL",
                params![conversation_id],
                |row| {
                    Ok(HostConversation {
                        user_id: row.get(0)?,
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }

    fn latest_open_turn_id(&self, conversation_id: &str) -> Result<Option<String>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        guard
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND terminal_state IS NULL \
                 ORDER BY ordinal DESC LIMIT 1",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    fn turn_id_for_native_id(
        &self,
        conversation_id: &str,
        native_turn_id: &str,
    ) -> Result<Option<String>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        guard
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    /// A user message opens the turn before the harness can announce its native
    /// turn id. Bind that id exactly once when the `started` event arrives.
    fn bind_native_turn_to_open_turn(
        &self,
        conversation_id: &str,
        native_turn_id: &str,
    ) -> Result<Option<String>, LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing: Option<String> = transaction
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            transaction.commit()?;
            return Ok(existing);
        }

        let candidate: Option<String> = transaction
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id IS NULL AND terminal_state IS NULL \
                 ORDER BY ordinal ASC LIMIT 1",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(turn_id) = candidate.as_deref() {
            transaction.execute(
                "UPDATE conversation_turns SET native_turn_id = ?1, entity_version = entity_version + 1 \
                 WHERE id = ?2",
                params![native_turn_id, turn_id],
            )?;
        }
        transaction.commit()?;
        Ok(candidate)
    }

    /// The conversation a thread reopens to, if it has one.
    pub(crate) fn thread_last_active_conversation(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        thread_last_active_binding_from_connection(&guard, user_id, thread_id)
    }

    /// Read the persisted restore pointer and its initial ledger page while
    /// holding one connection guard. A renderer therefore paints the exact
    /// conversation the thread selected without first guessing from timestamps.
    pub(crate) fn thread_last_active_restore(
        &self,
        user_id: &str,
        thread_id: &str,
        limit: i64,
    ) -> Result<Option<ThreadConversationRestore>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let Some(binding) = thread_last_active_binding_from_connection(&guard, user_id, thread_id)?
        else {
            return Ok(None);
        };
        let items =
            conversation_timeline_tail_from_connection(&guard, user_id, &binding.id, limit)?;
        let turns = match (items.first(), items.last()) {
            (Some(first), Some(last)) => conversation_turns_for_window_from_connection(
                &guard,
                user_id,
                &binding.id,
                first.sequence,
                last.sequence,
            )?,
            _ => Vec::new(),
        };
        Ok(Some(ThreadConversationRestore {
            binding,
            items,
            turns,
        }))
    }

    /// Open one saved conversation: claim its worktree's durable restore
    /// pointer and return the page needed to paint it.
    ///
    /// Selection and painting are one operation on purpose. A renderer that
    /// opened a tab and separately asked for history could paint a conversation
    /// the durable pointer never selected, so a restart would return the person
    /// to a different conversation than the one they were reading.
    ///
    /// The pointer moves only if the snapshot was assembled. Selection is the
    /// last statement in the transaction, so a failed or partial hydration
    /// returns an error with durable selection untouched, and the person's
    /// next restart still returns to the conversation they were last able to
    /// read. The whole operation is one write transaction: the reads are local
    /// and bounded by `limit`, and holding the single writer for them is the
    /// price of never publishing a selection Exec could not paint.
    ///
    /// This deliberately does not touch `conversations.updated_at` or the
    /// thread's `last_active`: reading history is not new activity, and
    /// reordering the list or the thread rail on a mere open would move rows
    /// out from under the person browsing them.
    pub(crate) fn open_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
        limit: i64,
    ) -> Result<ThreadConversationRestore, LedgerError> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Ownership is resolved from durable state, never from the caller: the
        // renderer supplies only a conversation id.
        let thread_id: Option<String> = transaction
            .query_row(
                "SELECT conversation.thread_id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND thread.deleted_at IS NULL",
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(thread_id) = thread_id else {
            return Err(LedgerError::UnknownConversation);
        };

        let binding = conversation_binding_from_connection(&transaction, user_id, conversation_id)?
            .ok_or(LedgerError::UnknownConversation)?;
        let items =
            conversation_timeline_tail_from_connection(&transaction, user_id, &binding.id, limit)?;
        let turns = match (items.first(), items.last()) {
            (Some(first), Some(last)) => conversation_turns_for_window_from_connection(
                &transaction,
                user_id,
                &binding.id,
                first.sequence,
                last.sequence,
            )?,
            _ => Vec::new(),
        };

        transaction.execute(
            "UPDATE threads SET last_active_conversation_id = ?1 \
             WHERE id = ?2 AND user_id = ?3",
            params![conversation_id, thread_id, user_id],
        )?;
        transaction.commit()?;

        Ok(ThreadConversationRestore {
            binding,
            items,
            turns,
        })
    }

    /// Local full-text search over user-visible message text.
    pub(crate) fn search_conversation_items(
        &self,
        user_id: &str,
        query: &str,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let mut statement = guard.prepare(
            "SELECT item.id, item.sequence, item.source, item.kind, item.turn_id, \
                    item.parent_item_id, item.text_content, item.payload_json, \
                    item.content_sha256, item.created_at,item.recovered,item.post_settlement \
             FROM conversation_search_fts AS fts \
             JOIN conversation_items AS item ON item.rowid = fts.rowid \
             JOIN conversations AS conversation ON conversation.id = item.conversation_id \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation_search_fts MATCH ?1 \
               AND item.user_id = ?2 \
               AND item.deleted_at IS NULL \
               AND conversation.deleted_at IS NULL \
               AND thread.deleted_at IS NULL \
               AND repository.deleted_at IS NULL \
             ORDER BY rank \
             LIMIT ?3",
        )?;
        let items = statement
            .query_map(params![query, user_id, limit], |row| {
                Ok(LedgerItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    source: row.get(2)?,
                    kind: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    text_content: row.get(6)?,
                    payload_json: row.get(7)?,
                    content_sha256: row.get(8)?,
                    created_at: row.get(9)?,
                    recovered: row.get::<_, i64>(10)? == 1,
                    post_settlement: row.get::<_, i64>(11)? == 1,
                    content_blocks: Vec::new(),
                    content_blocks_truncated: false,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(items)
    }
}

fn insert_user_attachments_in_transaction(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
    attachments: &[NewUserAttachment<'_>],
) -> Result<(), LedgerError> {
    for attachment in attachments {
        if attachment.id.is_empty()
            || attachment.link_id.is_empty()
            || attachment.sha256.len() != 64
            || !attachment
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
            || attachment.media_type.is_empty()
            || attachment.storage_path.is_empty()
        {
            return Err(LedgerError::InvalidEvent(
                "user attachment metadata is invalid".into(),
            ));
        }
        let byte_count =
            i64::try_from(attachment.byte_count).map_err(|_| LedgerError::TooLarge {
                field: "attachment.byte_count",
                bytes: usize::MAX,
            })?;
        transaction.execute(
            "INSERT INTO artifact_objects( \
               id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at \
             ) VALUES(?1,?2,?3,?4,?5,?6,'other',?7,?8)",
            params![
                attachment.id,
                item.user_id,
                item.conversation_id,
                attachment.sha256,
                byte_count,
                attachment.media_type,
                attachment.storage_path,
                item.now,
            ],
        )?;
        transaction.execute(
            "INSERT INTO conversation_item_artifacts( \
               id,conversation_item_id,artifact_id,relation,created_at \
             ) VALUES(?1,?2,?3,'attachment',?4)",
            params![attachment.link_id, item.id, attachment.id, item.now],
        )?;
    }
    Ok(())
}

pub(super) fn content_block_id(
    conversation_id: &str,
    canonical_key: &str,
    block_key: &str,
) -> String {
    format!(
        "block:{}",
        content_hash(&format!("{conversation_id}:{canonical_key}:{block_key}"))
    )
}

fn set_conversation_state_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
    state: ConversationState,
    now: i64,
) -> Result<(), LedgerError> {
    let changed = transaction.execute(
        "UPDATE conversations SET state = ?1, updated_at = ?2, \
           entity_version = entity_version + 1 \
         WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL",
        params![state.as_str(), now, conversation_id, user_id],
    )?;
    if changed == 0 {
        return Err(LedgerError::UnknownConversation);
    }
    Ok(())
}

fn latest_open_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
) -> Result<Option<String>, LedgerError> {
    transaction
        .query_row(
            "SELECT id FROM conversation_turns \
             WHERE conversation_id = ?1 AND terminal_state IS NULL \
             ORDER BY ordinal DESC LIMIT 1",
            params![conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(Into::into)
}

fn turn_id_for_native_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    transaction
        .query_row(
            "SELECT id FROM conversation_turns \
             WHERE conversation_id = ?1 AND native_turn_id = ?2",
            params![conversation_id, native_turn_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(Into::into)
}

fn bind_native_turn_to_open_turn_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    if let Some(existing) =
        turn_id_for_native_id_in_transaction(transaction, conversation_id, native_turn_id)?
    {
        return Ok(Some(existing));
    }
    let candidate: Option<String> = transaction
        .query_row(
            "SELECT id FROM conversation_turns \
             WHERE conversation_id = ?1 AND native_turn_id IS NULL AND terminal_state IS NULL \
             ORDER BY ordinal ASC LIMIT 1",
            params![conversation_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(turn_id) = candidate.as_deref() {
        transaction.execute(
            "UPDATE conversation_turns SET native_turn_id = ?1, \
               entity_version = entity_version + 1 WHERE id = ?2",
            params![native_turn_id, turn_id],
        )?;
    }
    Ok(candidate)
}

fn optional_exact_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: Option<&str>,
) -> Result<Option<String>, LedgerError> {
    let Some(exec_turn_id) = exec_turn_id else {
        return Ok(None);
    };
    exact_turn_id_in_transaction(transaction, conversation_id, Some(exec_turn_id))
}

fn exact_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: Option<&str>,
) -> Result<Option<String>, LedgerError> {
    let exec_turn_id = exec_turn_id.ok_or_else(|| {
        LedgerError::InvalidEvent("turn-owned harness event has no Exec turn id".into())
    })?;
    let exists: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversation_turns \
         WHERE id = ?1 AND conversation_id = ?2)",
        params![exec_turn_id, conversation_id],
        |row| row.get::<_, i64>(0).map(|value| value == 1),
    )?;
    if !exists {
        return Err(LedgerError::InvalidEvent(
            "harness event references an unknown Exec turn".into(),
        ));
    }
    Ok(Some(exec_turn_id.to_owned()))
}

fn bind_native_turn_to_exact_turn_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    let current: Option<Option<String>> = transaction
        .query_row(
            "SELECT native_turn_id FROM conversation_turns \
             WHERE id = ?1 AND conversation_id = ?2",
            params![exec_turn_id, conversation_id],
            |row| row.get(0),
        )
        .optional()?;
    match current {
        None => Err(LedgerError::InvalidEvent(
            "harness event references an unknown Exec turn".into(),
        )),
        Some(Some(existing)) if existing != native_turn_id => Err(LedgerError::InvalidEvent(
            "Exec turn is already bound to another native turn".into(),
        )),
        Some(Some(_)) => Ok(Some(exec_turn_id.to_owned())),
        Some(None) => {
            transaction.execute(
                "UPDATE conversation_turns SET native_turn_id = ?1, \
                   entity_version = entity_version + 1 WHERE id = ?2",
                params![native_turn_id, exec_turn_id],
            )?;
            Ok(Some(exec_turn_id.to_owned()))
        }
    }
}

fn settle_turn_in_transaction(
    transaction: &Transaction<'_>,
    settlement: &TurnSettlement<'_>,
) -> Result<(), LedgerError> {
    let current: Option<(Option<String>, Option<String>)> = transaction
        .query_row(
            "SELECT terminal_state,terminal_source_key FROM conversation_turns WHERE id=?1",
            [settlement.turn_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((terminal_state, terminal_source_key)) = current else {
        return Err(LedgerError::UnknownConversation);
    };
    match (terminal_state.as_deref(), terminal_source_key.as_deref()) {
        (Some(state), Some(source))
            if state == settlement.terminal_state.as_str()
                && source == settlement.terminal_source_key => {}
        (Some(_), _) => {
            return Err(LedgerError::InvalidEvent(
                "terminal execution state is immutable".into(),
            ));
        }
        (None, _) => {
            transaction.execute(
                "UPDATE conversation_turns SET lifecycle_state='finalizing',terminal_state=?1, \
                   terminal_source_key=?2,settled_at=?3,completed_at=?3, \
                   entity_version=entity_version+1 WHERE id=?4 AND terminal_state IS NULL",
                params![
                    settlement.terminal_state.as_str(),
                    settlement.terminal_source_key,
                    settlement.now,
                    settlement.turn_id
                ],
            )?;
        }
    }
    recompute_output_disposition(transaction, settlement.turn_id)?;
    Ok(())
}

fn turn_is_terminal(transaction: &Transaction<'_>, turn_id: &str) -> Result<bool, LedgerError> {
    transaction
        .query_row(
            "SELECT terminal_state IS NOT NULL FROM conversation_turns WHERE id=?1",
            [turn_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("item references an unknown Exec turn".into()))
}

/// Recompute terminal assistant truth from current rows only.
///
/// This function must run inside every transaction that can alter an assistant
/// item or one of its descendant blocks. It deliberately reads no wall clock
/// and accepts no adapter-proposed disposition.
pub(super) fn recompute_output_disposition(
    transaction: &Transaction<'_>,
    turn_id: &str,
) -> Result<Option<OutputDisposition>, LedgerError> {
    transaction.execute(
        "UPDATE conversation_turns SET lifecycle_state=CASE \
           WHEN EXISTS(SELECT 1 FROM artifact_ingests \
                       WHERE turn_id=?1 AND status IN ('open','finalizing')) \
             THEN 'finalizing' ELSE 'settled' END \
         WHERE id=?1 AND terminal_state IS NOT NULL AND lifecycle_state<>'catching_up'",
        [turn_id],
    )?;
    let contract: Option<String> = transaction
        .query_row(
            "SELECT terminal_assistant_contract FROM conversation_turns WHERE id=?1",
            [turn_id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let Some(contract) = contract else {
        return Ok(None);
    };

    let mut statement = transaction.prepare(
        "SELECT item.recovered, item.normalized_status, \
                COALESCE(length(item.text_content),0), \
                EXISTS( \
                  SELECT 1 FROM conversation_item_content_blocks AS block \
                  LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id \
                  WHERE block.conversation_item_id=item.id AND ( \
                    block.complete=0 OR block.pending_artifact_stream_key IS NOT NULL OR \
                    (block.storage_kind='artifact' AND (artifact.id IS NULL OR artifact.deleted_at IS NOT NULL)) \
                  ) \
                ), \
                COALESCE(( \
                  SELECT SUM(CASE WHEN block.storage_kind='reference' THEN 0 ELSE block.byte_count END) \
                  FROM conversation_item_content_blocks AS block \
                  WHERE block.conversation_item_id=item.id \
                ),0) \
         FROM conversation_items AS item \
         WHERE item.turn_id=?1 AND item.kind='assistant_message' AND item.deleted_at IS NULL",
    )?;
    let rows = statement.query_map([turn_id], |row| {
        Ok((
            row.get::<_, i64>(0)? == 1,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)? == 1,
            row.get::<_, i64>(4)?,
        ))
    })?;

    let mut incomplete = false;
    let mut incomplete_usable = false;
    let mut complete_recovered = false;
    let mut complete_normal = false;
    for row in rows {
        let (recovered, status, text_bytes, incomplete_block, block_bytes) = row?;
        let usable = text_bytes > 0 || block_bytes > 0;
        let item_incomplete = status
            .as_deref()
            .is_some_and(|status| !matches!(status, "completed" | "succeeded"));
        if item_incomplete || incomplete_block {
            incomplete = true;
            incomplete_usable |= usable;
        } else if usable && recovered {
            complete_recovered = true;
        } else if usable {
            complete_normal = true;
        }
    }

    let disposition = if incomplete {
        if incomplete_usable {
            OutputDisposition::Partial
        } else {
            OutputDisposition::Missing
        }
    } else if complete_recovered {
        OutputDisposition::Recovered
    } else if complete_normal {
        OutputDisposition::Present
    } else {
        match contract.as_str() {
            "required" => OutputDisposition::Missing,
            "optional" => OutputDisposition::UnverifiedEmpty,
            "not_applicable" => OutputDisposition::IntentionallyEmpty,
            _ => {
                return Err(LedgerError::Database(
                    "stored terminal assistant contract is invalid".into(),
                ));
            }
        }
    };
    transaction.execute(
        "UPDATE conversation_turns SET output_disposition=?1, \
           entity_version=entity_version+1 WHERE id=?2 AND output_disposition IS NOT ?1",
        params![disposition.as_str(), turn_id],
    )?;
    Ok(Some(disposition))
}

fn begin_turn_in_transaction(
    transaction: &Transaction<'_>,
    turn: &NewTurn<'_>,
) -> Result<i64, LedgerError> {
    if let Some(native_turn_id) = turn.native_turn_id {
        let existing: Option<i64> = transaction
            .query_row(
                "SELECT ordinal FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![turn.conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(ordinal) = existing {
            return Ok(ordinal);
        }
    }

    let ordinal: i64 = transaction.query_row(
        "SELECT COALESCE(MAX(ordinal), 0) + 1 FROM conversation_turns \
         WHERE conversation_id = ?1",
        params![turn.conversation_id],
        |row| row.get(0),
    )?;
    transaction.execute(
        "INSERT INTO conversation_turns( \
           id, conversation_id, user_item_id, ordinal, native_turn_id, \
           harness_id, model_id, adapter_version, started_at, created_at, \
           lifecycle_state, terminal_assistant_contract \
         ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, 'working', \
           (SELECT terminal_assistant_contract FROM conversations WHERE id=?2))",
        params![
            turn.id,
            turn.conversation_id,
            turn.user_item_id,
            ordinal,
            turn.native_turn_id,
            turn.harness_id,
            turn.model_id,
            turn.adapter_version,
            turn.now,
        ],
    )?;
    let updated = transaction.execute(
        "UPDATE conversation_items SET turn_id = ?1 WHERE id = ?2 AND conversation_id = ?3",
        params![turn.id, turn.user_item_id, turn.conversation_id],
    )?;
    if updated != 1 {
        return Err(LedgerError::Database(
            "turn user item is missing from its conversation".into(),
        ));
    }
    Ok(ordinal)
}

/// Name a conversation after the first task a person committed to it.
///
/// This runs inside the same transaction as the user item and its turn, so the
/// title a person sees is derived exactly once from durable history rather than
/// from renderer state that a crash could lose. It only ever replaces a
/// generated placeholder: a title the person or the coding agent chose is
/// never overwritten.
fn name_conversation_from_first_task(
    transaction: &Transaction<'_>,
    input: &BeginUserTurn<'_>,
) -> Result<(), LedgerError> {
    let Some(title) = input
        .item
        .text_content
        .and_then(super::conversations::derive_conversation_title)
    else {
        return Ok(());
    };
    transaction.execute(
        "UPDATE conversations SET title = ?1, entity_version = entity_version + 1 \
         WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL \
           AND title_source = 'generated'",
        params![title, input.item.conversation_id, input.item.user_id],
    )?;
    Ok(())
}

fn validate_append_item(item: &AppendItem<'_>) -> Result<(), LedgerError> {
    if let Some(text) = item.text_content {
        if text.len() > MAX_TEXT_BYTES {
            return Err(LedgerError::TooLarge {
                field: "text_content",
                bytes: text.len(),
            });
        }
    }
    if let Some(payload) = item.payload_json {
        if payload.len() > MAX_PAYLOAD_BYTES {
            return Err(LedgerError::TooLarge {
                field: "payload_json",
                bytes: payload.len(),
            });
        }
    }
    Ok(())
}

#[derive(Debug)]
struct ExistingCurrentItem {
    id: String,
    sequence: i64,
    revision: i64,
    payload_sha256: String,
    turn_id: Option<String>,
    parent_item_id: Option<String>,
    source: String,
    kind: String,
    rowid: i64,
    text_content: Option<String>,
}

#[derive(Serialize)]
struct CanonicalItemPayload<'a> {
    source: &'a str,
    kind: &'a str,
    turn_id: Option<&'a str>,
    parent_item_id: Option<&'a str>,
    semantic_type: &'a str,
    normalized_status: Option<&'a str>,
    native_status: Option<&'a str>,
    content_origin: &'a str,
    rights_basis: &'a str,
    text_content: Option<&'a str>,
    payload: Option<Value>,
    recovered: bool,
    post_settlement: bool,
}

fn validate_item_mutation(mutation: &ItemMutation<'_>) -> Result<(), LedgerError> {
    if mutation.id.is_empty()
        || mutation.conversation_id.is_empty()
        || mutation.canonical_key.is_empty()
    {
        return Err(LedgerError::InvalidEvent(
            "current item identity fields must not be empty".into(),
        ));
    }
    if mutation.revision < 0 {
        return Err(LedgerError::InvalidEvent(
            "current item revision must be non-negative".into(),
        ));
    }
    validate_bounded_field(
        "canonical_key",
        mutation.canonical_key,
        MAX_CANONICAL_KEY_BYTES,
    )?;
    validate_bounded_field(
        "semantic_type",
        mutation.semantic_type,
        MAX_SEMANTIC_LABEL_BYTES,
    )?;
    validate_bounded_field(
        "rights_basis",
        mutation.rights_basis,
        MAX_SEMANTIC_LABEL_BYTES,
    )?;
    if mutation.semantic_type.is_empty() {
        return Err(LedgerError::InvalidEvent(
            "semantic_type must not be empty".into(),
        ));
    }
    for (field, value) in [
        ("normalized_status", mutation.normalized_status),
        ("native_status", mutation.native_status),
    ] {
        if let Some(value) = value {
            validate_bounded_field(field, value, MAX_SEMANTIC_LABEL_BYTES)?;
        }
    }
    if let Some(status) = mutation.normalized_status {
        if status.is_empty()
            || !status
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        {
            return Err(LedgerError::InvalidEvent(
                "normalized_status must use lowercase ASCII words".into(),
            ));
        }
    }
    validate_bounded_optional("text_content", mutation.text_content, MAX_TEXT_BYTES)?;
    validate_bounded_optional("payload_json", mutation.payload_json, MAX_PAYLOAD_BYTES)?;
    if let Some(payload) = mutation.payload_json {
        serde_json::from_str::<Value>(payload).map_err(|error| {
            LedgerError::InvalidEvent(format!("payload_json is not valid JSON: {error}"))
        })?;
    }
    Ok(())
}

fn validate_bounded_optional(
    field: &'static str,
    value: Option<&str>,
    maximum: usize,
) -> Result<(), LedgerError> {
    if let Some(value) = value {
        validate_bounded_field(field, value, maximum)?;
    }
    Ok(())
}

fn validate_bounded_field(
    field: &'static str,
    value: &str,
    maximum: usize,
) -> Result<(), LedgerError> {
    if value.len() > maximum {
        return Err(LedgerError::TooLarge {
            field,
            bytes: value.len(),
        });
    }
    Ok(())
}

fn canonical_item_payload_hash(mutation: &ItemMutation<'_>) -> Result<String, LedgerError> {
    let payload = mutation
        .payload_json
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|error| {
            LedgerError::InvalidEvent(format!("payload_json is not valid JSON: {error}"))
        })?
        .map(sort_json_value);
    let canonical = CanonicalItemPayload {
        source: mutation.source.as_str(),
        kind: mutation.kind.as_str(),
        turn_id: mutation.turn_id,
        parent_item_id: mutation.parent_item_id,
        semantic_type: mutation.semantic_type,
        normalized_status: mutation.normalized_status,
        native_status: mutation.native_status,
        content_origin: mutation.content_origin.as_str(),
        rights_basis: mutation.rights_basis,
        text_content: mutation.text_content,
        payload,
        recovered: mutation.recovered,
        post_settlement: mutation.post_settlement,
    };
    let bytes = serde_json::to_vec(&canonical).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize current item: {error}"))
    })?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn canonical_item_upsert_payload_hash(event: &ItemUpsertEvent) -> Result<String, LedgerError> {
    let value = serde_json::to_value(event).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize item upsert: {error}"))
    })?;
    let bytes = serde_json::to_vec(&sort_json_value(value)).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize item upsert: {error}"))
    })?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn sort_json_value(value: Value) -> Value {
    match value {
        Value::Array(values) => Value::Array(values.into_iter().map(sort_json_value).collect()),
        Value::Object(values) => {
            let mut entries = values.into_iter().collect::<Vec<_>>();
            entries.sort_unstable_by(|left, right| left.0.cmp(&right.0));
            Value::Object(
                entries
                    .into_iter()
                    .map(|(key, value)| (key, sort_json_value(value)))
                    .collect(),
            )
        }
        scalar => scalar,
    }
}

fn upsert_current_item_in_transaction(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
    payload_sha256: &str,
) -> Result<UpsertResult, LedgerError> {
    let conversation: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT user_id, thread_id, last_sequence FROM conversations \
             WHERE id=?1 AND deleted_at IS NULL",
            [mutation.conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (owner, thread_id, last_sequence) = match conversation {
        None => return Err(LedgerError::UnknownConversation),
        Some((owner, _, _)) if owner != mutation.user_id => return Err(LedgerError::NotOwned),
        Some(row) => row,
    };
    debug_assert_eq!(owner, mutation.user_id);
    let existing = transaction
        .query_row(
            "SELECT item.id,item.sequence,item.revision,item.current_payload_sha256, \
                    item.turn_id,item.parent_item_id,item.source,item.kind,item.rowid,item.text_content \
             FROM conversation_item_identities AS identity \
             JOIN conversation_items AS item ON item.id=identity.conversation_item_id \
             WHERE identity.conversation_id=?1 AND identity.canonical_key=?2 \
               AND item.deleted_at IS NULL",
            params![mutation.conversation_id, mutation.canonical_key],
            |row| {
                Ok(ExistingCurrentItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    revision: row.get(2)?,
                    payload_sha256: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    source: row.get(6)?,
                    kind: row.get(7)?,
                    rowid: row.get(8)?,
                    text_content: row.get(9)?,
                })
            },
        )
        .optional()?;

    let Some(existing) = existing else {
        validate_item_relations(transaction, mutation)?;
        return insert_current_item(
            transaction,
            mutation,
            payload_sha256,
            &thread_id,
            last_sequence + 1,
        );
    };
    if mutation.revision < existing.revision {
        return Ok(UpsertResult::Stale {
            item_id: existing.id,
            sequence: existing.sequence,
        });
    }
    if mutation.revision == existing.revision {
        if payload_sha256 == existing.payload_sha256 {
            return Ok(UpsertResult::Duplicate {
                item_id: existing.id,
                sequence: existing.sequence,
            });
        }
        if let Some(turn_id) = existing.turn_id.as_deref() {
            transaction.execute(
                "UPDATE conversation_turns SET integrity_state='incomplete', \
                   integrity_code='canonical_key_conflict',entity_version=entity_version+1 \
                 WHERE id=?1 AND conversation_id=?2",
                params![turn_id, mutation.conversation_id],
            )?;
        }
        return Ok(UpsertResult::ConflictKeptCurrent {
            item_id: existing.id,
            sequence: existing.sequence,
        });
    }

    validate_item_relations(transaction, mutation)?;
    validate_immutable_current_item(&existing, mutation)?;
    replace_search_row(
        transaction,
        existing.rowid,
        &existing.kind,
        existing.text_content.as_deref(),
        mutation.kind,
        mutation.text_content,
    )?;
    let content_sha256 = mutation
        .text_content
        .or(mutation.payload_json)
        .map(content_hash);
    let changed = transaction.execute(
        "UPDATE conversation_items SET semantic_type=?1,revision=?2,normalized_status=?3, \
           native_status=?4,current_payload_sha256=?5,content_origin=?6,rights_basis=?7, \
           text_content=?8,payload_json=?9,content_sha256=?10,recovered=?11,post_settlement=?12, \
           entity_version=entity_version+1 \
         WHERE id=?13 AND conversation_id=?14 AND deleted_at IS NULL",
        params![
            mutation.semantic_type,
            mutation.revision,
            mutation.normalized_status,
            mutation.native_status,
            payload_sha256,
            mutation.content_origin.as_str(),
            mutation.rights_basis,
            mutation.text_content,
            mutation.payload_json,
            content_sha256,
            mutation.recovered as i64,
            mutation.post_settlement as i64,
            existing.id,
            mutation.conversation_id,
        ],
    )?;
    if changed != 1 {
        return Err(LedgerError::Database(
            "current item disappeared during its update".into(),
        ));
    }
    touch_conversation_and_thread(
        transaction,
        mutation.conversation_id,
        &thread_id,
        None,
        mutation.now,
    )?;
    Ok(UpsertResult::Updated {
        item_id: existing.id,
        sequence: existing.sequence,
    })
}

fn validate_item_relations(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
) -> Result<(), LedgerError> {
    if let Some(turn_id) = mutation.turn_id {
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation_turns WHERE id=?1 AND conversation_id=?2)",
            params![turn_id, mutation.conversation_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )?;
        if !exists {
            return Err(LedgerError::InvalidEvent(
                "current item references an unknown Exec turn".into(),
            ));
        }
    }
    if let Some(parent_id) = mutation.parent_item_id {
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation_items WHERE id=?1 AND conversation_id=?2)",
            params![parent_id, mutation.conversation_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )?;
        if !exists {
            return Err(LedgerError::InvalidEvent(
                "current item references an unknown parent item".into(),
            ));
        }
    }
    Ok(())
}

fn validate_immutable_current_item(
    existing: &ExistingCurrentItem,
    mutation: &ItemMutation<'_>,
) -> Result<(), LedgerError> {
    if existing.id != mutation.id
        || existing.turn_id.as_deref() != mutation.turn_id
        || existing.parent_item_id.as_deref() != mutation.parent_item_id
        || existing.source != mutation.source.as_str()
        || existing.kind != mutation.kind.as_str()
    {
        return Err(LedgerError::InvalidEvent(
            "higher revision attempted to change immutable current item identity".into(),
        ));
    }
    Ok(())
}

fn insert_current_item(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
    payload_sha256: &str,
    thread_id: &str,
    sequence: i64,
) -> Result<UpsertResult, LedgerError> {
    let content_sha256 = mutation
        .text_content
        .or(mutation.payload_json)
        .map(content_hash);
    transaction.execute(
        "INSERT INTO conversation_items( \
           id,conversation_id,user_id,sequence,source,kind,turn_id,parent_item_id, \
           content_origin,rights_basis,text_content,payload_json,content_sha256,created_at, \
           semantic_type,revision,normalized_status,native_status,current_payload_sha256, \
           recovered,post_settlement \
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)",
        params![
            mutation.id,
            mutation.conversation_id,
            mutation.user_id,
            sequence,
            mutation.source.as_str(),
            mutation.kind.as_str(),
            mutation.turn_id,
            mutation.parent_item_id,
            mutation.content_origin.as_str(),
            mutation.rights_basis,
            mutation.text_content,
            mutation.payload_json,
            content_sha256,
            mutation.now,
            mutation.semantic_type,
            mutation.revision,
            mutation.normalized_status,
            mutation.native_status,
            payload_sha256,
            mutation.recovered as i64,
            mutation.post_settlement as i64,
        ],
    )?;
    let rowid = transaction.last_insert_rowid();
    transaction.execute(
        "INSERT INTO conversation_item_identities( \
           conversation_id,canonical_key,conversation_item_id \
         ) VALUES(?1,?2,?3)",
        params![
            mutation.conversation_id,
            mutation.canonical_key,
            mutation.id
        ],
    )?;
    if mutation.kind.is_searchable() {
        if let Some(text) = mutation.text_content {
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid,text_content) VALUES(?1,?2)",
                params![rowid, text],
            )?;
        }
    }
    let append_view = AppendItem {
        id: mutation.id,
        conversation_id: mutation.conversation_id,
        user_id: mutation.user_id,
        source: mutation.source,
        kind: mutation.kind,
        native_event_id: None,
        turn_id: mutation.turn_id,
        parent_item_id: mutation.parent_item_id,
        content_origin: mutation.content_origin,
        rights_basis: mutation.rights_basis,
        text_content: mutation.text_content,
        payload_json: mutation.payload_json,
        now: mutation.now,
    };
    super::data_collection::queue_item_if_eligible(
        transaction,
        &append_view,
        thread_id,
        sequence,
        content_sha256.as_deref(),
    )?;
    touch_conversation_and_thread(
        transaction,
        mutation.conversation_id,
        thread_id,
        Some(sequence),
        mutation.now,
    )?;
    Ok(UpsertResult::Inserted {
        item_id: mutation.id.into(),
        sequence,
    })
}

fn replace_search_row(
    transaction: &Transaction<'_>,
    rowid: i64,
    old_kind: &str,
    old_text: Option<&str>,
    new_kind: ItemKind,
    new_text: Option<&str>,
) -> Result<(), LedgerError> {
    if ItemKind::from_str(old_kind).is_some_and(ItemKind::is_searchable) && old_text.is_some() {
        transaction.execute(
            "DELETE FROM conversation_search_fts WHERE rowid=?1",
            [rowid],
        )?;
    }
    if new_kind.is_searchable() {
        if let Some(text) = new_text {
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid,text_content) VALUES(?1,?2)",
                params![rowid, text],
            )?;
        }
    }
    Ok(())
}

fn touch_conversation_and_thread(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    thread_id: &str,
    sequence: Option<i64>,
    now: i64,
) -> Result<(), LedgerError> {
    match sequence {
        Some(sequence) => {
            transaction.execute(
                "UPDATE conversations SET last_sequence=?1,updated_at=?2, \
                   entity_version=entity_version+1 WHERE id=?3",
                params![sequence, now, conversation_id],
            )?;
        }
        None => {
            transaction.execute(
                "UPDATE conversations SET updated_at=?1,entity_version=entity_version+1 WHERE id=?2",
                params![now, conversation_id],
            )?;
        }
    }
    transaction.execute(
        "UPDATE threads SET last_active_conversation_id=?1,last_active=?2,updated_at=?2 \
         WHERE id=?3",
        params![conversation_id, now, thread_id],
    )?;
    Ok(())
}

fn append_item_in_transaction(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
) -> Result<AppendOutcome, LedgerError> {
    validate_append_item(item)?;
    let conversation: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT conversation.user_id, conversation.thread_id, conversation.last_sequence \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             WHERE conversation.id = ?1 AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL AND thread.deleted_at IS NULL \
               AND thread.state = 'active'",
            params![item.conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (owner, thread_id, last_sequence) = match conversation {
        None => return Err(LedgerError::UnknownConversation),
        Some((owner, _, _)) if owner != item.user_id => return Err(LedgerError::NotOwned),
        Some(row) => row,
    };
    debug_assert_eq!(owner, item.user_id);

    if let Some(native_event_id) = item.native_event_id {
        let existing: Option<(String, i64)> = transaction
            .query_row(
                "SELECT id, sequence FROM conversation_items \
                 WHERE conversation_id = ?1 AND native_event_id = ?2",
                params![item.conversation_id, native_event_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((item_id, sequence)) = existing {
            return Ok(AppendOutcome::Deduplicated { item_id, sequence });
        }
    }

    let sequence = last_sequence + 1;
    let content_sha256 = item.text_content.or(item.payload_json).map(content_hash);
    transaction.execute(
        "INSERT INTO conversation_items( \
           id, conversation_id, user_id, sequence, source, kind, turn_id, \
           parent_item_id, native_event_id, content_origin, rights_basis, \
           text_content, payload_json, content_sha256, created_at \
         ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            item.id,
            item.conversation_id,
            item.user_id,
            sequence,
            item.source.as_str(),
            item.kind.as_str(),
            item.turn_id,
            item.parent_item_id,
            item.native_event_id,
            item.content_origin.as_str(),
            item.rights_basis,
            item.text_content,
            item.payload_json,
            content_sha256,
            item.now,
        ],
    )?;
    super::data_collection::queue_item_if_eligible(
        transaction,
        item,
        &thread_id,
        sequence,
        content_sha256.as_deref(),
    )?;
    if item.kind.is_searchable() {
        if let Some(text) = item.text_content {
            let rowid = transaction.last_insert_rowid();
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid, text_content) VALUES(?1, ?2)",
                params![rowid, text],
            )?;
        }
    }
    transaction.execute(
        "UPDATE conversations SET last_sequence = ?1, updated_at = ?2, \
           entity_version = entity_version + 1 WHERE id = ?3",
        params![sequence, item.now, item.conversation_id],
    )?;
    transaction.execute(
        "UPDATE threads SET last_active_conversation_id = ?1, last_active = ?2, \
           updated_at = ?2 WHERE id = ?3",
        params![item.conversation_id, item.now, thread_id],
    )?;
    Ok(AppendOutcome::Appended {
        item_id: item.id.to_string(),
        sequence,
    })
}

fn safe_target_from_protocol(target: &HarnessSafeTarget) -> Result<SafeTarget, LedgerError> {
    match target {
        HarnessSafeTarget::File { path } => Ok(SafeTarget::File { path: path.clone() }),
        HarnessSafeTarget::Url { url } => Ok(SafeTarget::Url { url: url.clone() }),
        HarnessSafeTarget::Source { path, line, column } => Ok(SafeTarget::Source {
            path: path.clone(),
            line: (*line).try_into().map_err(|_| {
                LedgerError::InvalidEvent("source reference line is invalid".into())
            })?,
            column: column
                .map(|value| {
                    value.try_into().map_err(|_| {
                        LedgerError::InvalidEvent("source reference column is invalid".into())
                    })
                })
                .transpose()?,
        }),
        HarnessSafeTarget::Unavailable => Ok(SafeTarget::Unavailable),
    }
}

fn terminal_state_for_event(status: TurnEventStatus) -> TurnTerminalState {
    match status {
        TurnEventStatus::Completed => TurnTerminalState::Completed,
        TurnEventStatus::Interrupted => TurnTerminalState::Interrupted,
        TurnEventStatus::Failed => TurnTerminalState::Failed,
        TurnEventStatus::Cancelled => TurnTerminalState::Cancelled,
        TurnEventStatus::Started => unreachable!("started turns have no terminal state"),
    }
}

fn binding_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConversationBinding> {
    Ok(ConversationBinding {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        title: row.get(2)?,
        harness_id: row.get(3)?,
        native_session_id: row.get(4)?,
        selected_model_id: row.get(5)?,
        adapter_version: row.get(6)?,
        transcript_protocol: row.get(7)?,
        state: row.get(8)?,
        last_sequence: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn conversation_turns_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Vec<LedgerTurn>, LedgerError> {
    let owned: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations \
         WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL)",
        params![conversation_id, user_id],
        |row| row.get(0),
    )?;
    if !owned {
        return Err(LedgerError::UnknownConversation);
    }
    let mut statement = connection.prepare(
        "SELECT id,user_item_id,ordinal,lifecycle_state,terminal_state, \
                terminal_assistant_contract,output_disposition,integrity_state, \
                integrity_code,settled_at,completed_at \
         FROM conversation_turns WHERE conversation_id=?1 ORDER BY ordinal",
    )?;
    let rows = statement.query_map([conversation_id], |row| {
        Ok(LedgerTurn {
            id: row.get(0)?,
            user_item_id: row.get(1)?,
            ordinal: row.get(2)?,
            lifecycle_state: row.get(3)?,
            terminal_state: row.get(4)?,
            terminal_assistant_contract: row.get(5)?,
            output_disposition: row.get(6)?,
            integrity_state: row.get(7)?,
            integrity_code: row.get(8)?,
            settled_at: row.get(9)?,
            completed_at: row.get(10)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

fn conversation_turns_for_window_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    oldest: i64,
    newest: i64,
) -> Result<Vec<LedgerTurn>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT turn.id,turn.user_item_id,turn.ordinal,turn.lifecycle_state,turn.terminal_state, \
                turn.terminal_assistant_contract,turn.output_disposition,turn.integrity_state, \
                turn.integrity_code,turn.settled_at,turn.completed_at \
         FROM conversation_turns AS turn \
         JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
         WHERE conversation.id=?1 AND conversation.user_id=?2 AND conversation.deleted_at IS NULL \
           AND ( \
             EXISTS(SELECT 1 FROM conversation_items AS item \
                    WHERE item.turn_id=turn.id AND item.sequence BETWEEN ?3 AND ?4) \
             OR EXISTS(SELECT 1 FROM conversation_items AS item \
                       WHERE item.id=turn.user_item_id AND item.sequence BETWEEN ?3 AND ?4) \
           ) \
         ORDER BY turn.ordinal",
    )?;
    let rows = statement.query_map(params![conversation_id, user_id, oldest, newest], |row| {
        Ok(LedgerTurn {
            id: row.get(0)?,
            user_item_id: row.get(1)?,
            ordinal: row.get(2)?,
            lifecycle_state: row.get(3)?,
            terminal_state: row.get(4)?,
            terminal_assistant_contract: row.get(5)?,
            output_disposition: row.get(6)?,
            integrity_state: row.get(7)?,
            integrity_code: row.get(8)?,
            settled_at: row.get(9)?,
            completed_at: row.get(10)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

fn conversation_timeline_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    after_sequence: i64,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
           AND sequence > ?3 \
         ORDER BY sequence \
         LIMIT ?4",
    )?;
    let mut items = statement
        .query_map(
            params![conversation_id, user_id, after_sequence, limit],
            |row| {
                Ok(LedgerItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    source: row.get(2)?,
                    kind: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    text_content: row.get(6)?,
                    payload_json: row.get(7)?,
                    content_sha256: row.get(8)?,
                    created_at: row.get(9)?,
                    recovered: row.get::<_, i64>(10)? == 1,
                    post_settlement: row.get::<_, i64>(11)? == 1,
                    content_blocks: Vec::new(),
                    content_blocks_truncated: false,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}

/// Read the newest restore page without making a long conversation paint from
/// its oldest message. The SQL reads backwards for the index, then reverses to
/// retain chronological rendering order.
fn conversation_timeline_tail_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
         ORDER BY sequence DESC \
         LIMIT ?3",
    )?;
    let mut items = statement
        .query_map(params![conversation_id, user_id, limit], |row| {
            Ok(LedgerItem {
                id: row.get(0)?,
                sequence: row.get(1)?,
                source: row.get(2)?,
                kind: row.get(3)?,
                turn_id: row.get(4)?,
                parent_item_id: row.get(5)?,
                text_content: row.get(6)?,
                payload_json: row.get(7)?,
                content_sha256: row.get(8)?,
                created_at: row.get(9)?,
                recovered: row.get::<_, i64>(10)? == 1,
                post_settlement: row.get::<_, i64>(11)? == 1,
                content_blocks: Vec::new(),
                content_blocks_truncated: false,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    items.reverse();
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}

fn conversation_timeline_before_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    before_sequence: Option<i64>,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let boundary = before_sequence.unwrap_or(i64::MAX);
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
           AND sequence < ?3 \
         ORDER BY sequence DESC \
         LIMIT ?4",
    )?;
    let mut items = statement
        .query_map(
            params![conversation_id, user_id, boundary, limit.clamp(1, 500)],
            |row| {
                Ok(LedgerItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    source: row.get(2)?,
                    kind: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    text_content: row.get(6)?,
                    payload_json: row.get(7)?,
                    content_sha256: row.get(8)?,
                    created_at: row.get(9)?,
                    recovered: row.get::<_, i64>(10)? == 1,
                    post_settlement: row.get::<_, i64>(11)? == 1,
                    content_blocks: Vec::new(),
                    content_blocks_truncated: false,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    items.reverse();
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}

fn conversation_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    let binding = connection
        .query_row(
            "SELECT id, thread_id, title, harness_id, native_session_id, \
                    selected_model_id, adapter_version, transcript_protocol, \
                    state, last_sequence, \
                    created_at, updated_at \
             FROM conversations \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND archived_at IS NULL",
            params![conversation_id, user_id],
            binding_from_row,
        )
        .optional()?;
    Ok(binding)
}

fn thread_last_active_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    let binding = connection
        .query_row(
            "SELECT c.id, c.thread_id, c.title, c.harness_id, c.native_session_id, \
                    c.selected_model_id, c.adapter_version, c.transcript_protocol, \
                    c.state, c.last_sequence, \
                    c.created_at, c.updated_at \
             FROM threads AS t \
             JOIN conversations AS c ON c.id = t.last_active_conversation_id \
             WHERE t.id = ?1 AND t.user_id = ?2 AND c.deleted_at IS NULL \
               AND c.archived_at IS NULL",
            params![thread_id, user_id],
            binding_from_row,
        )
        .optional()?;
    Ok(binding)
}
