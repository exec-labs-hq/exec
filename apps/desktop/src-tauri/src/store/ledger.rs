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
use sha2::{Digest, Sha256};

use super::{db_error, Store};
use crate::harness_host::protocol::{
    HarnessEvent, HarnessEventEnvelope, SessionPhase, TurnEventStatus,
};

#[cfg(test)]
mod schema_contract_tests;
#[cfg(test)]
mod writer_tests;

/// Largest user-visible text one item may hold. Beyond this the caller stores an
/// artifact and appends an `artifact_ref` item instead.
pub(crate) const MAX_TEXT_BYTES: usize = 64 * 1024;
/// Largest structured metadata payload one item may hold. `payload_json` is for
/// bounded, redacted metadata; raw tool output belongs in an artifact.
pub(crate) const MAX_PAYLOAD_BYTES: usize = 16 * 1024;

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
            Self::Database(message) => write!(formatter, "{message}"),
        }
    }
}

impl From<rusqlite::Error> for LedgerError {
    fn from(error: rusqlite::Error) -> Self {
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

/// What an append did. `Deduplicated` is a success: the event was already
/// durable, so a replay after a restart is a no-op rather than a second item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AppendOutcome {
    Appended { item_id: String, sequence: i64 },
    Deduplicated { item_id: String, sequence: i64 },
}

impl AppendOutcome {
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
                "SELECT user_id FROM threads WHERE id = ?1 AND deleted_at IS NULL",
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
               harness_id, selected_model_id, adapter_version, state, title_source \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, 'creating', ?9)",
            params![
                binding.id,
                binding.thread_id,
                binding.user_id,
                binding.title,
                binding.now,
                binding.harness_id,
                binding.selected_model_id,
                binding.adapter_version,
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
    pub(crate) fn bind_native_session(
        &self,
        user_id: &str,
        conversation_id: &str,
        native_session_id: Option<&str>,
        selected_model_id: Option<&str>,
        adapter_version: Option<&str>,
        now: i64,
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
               state = 'ready', \
               updated_at = ?4, \
               entity_version = entity_version + 1 \
             WHERE id = ?5 AND user_id = ?6 AND deleted_at IS NULL",
            params![
                native_session_id,
                selected_model_id,
                adapter_version,
                now,
                conversation_id,
                user_id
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
            LedgerError::Database(format!("could not encode harness event: {error}"))
        })?;
        let (kind, text_content, content_origin, turn_id) = match &envelope.event {
            HarnessEvent::MessageCompletedEvent(event) => (
                ItemKind::AssistantMessage,
                Some(event.text.as_str()),
                ContentOrigin::HarnessGenerated,
                latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
            ),
            HarnessEvent::ActivityEvent(_) => (
                ItemKind::Activity,
                None,
                ContentOrigin::HarnessGenerated,
                latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
            ),
            HarnessEvent::ApprovalRequestEvent(_) => (
                ItemKind::ApprovalRequest,
                None,
                ContentOrigin::HarnessGenerated,
                latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
            ),
            HarnessEvent::QuestionEvent(_) => (
                ItemKind::Question,
                None,
                ContentOrigin::HarnessGenerated,
                latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
            ),
            HarnessEvent::UsageEvent(_) => (
                ItemKind::Usage,
                None,
                ContentOrigin::HarnessGenerated,
                latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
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
                    latest_open_turn_id_in_transaction(&transaction, conversation_id)?,
                )
            }
            HarnessEvent::PhaseChangedEvent(event) => {
                set_conversation_state_in_transaction(
                    &transaction,
                    &user_id,
                    conversation_id,
                    conversation_state_for_phase(event.phase),
                    now,
                )?;
                (ItemKind::State, None, ContentOrigin::SystemGenerated, None)
            }
            HarnessEvent::TurnEvent(event) => {
                let turn_id = match event.status {
                    TurnEventStatus::Started => bind_native_turn_to_open_turn_in_transaction(
                        &transaction,
                        conversation_id,
                        &event.native_turn_id,
                    )?,
                    TurnEventStatus::Completed
                    | TurnEventStatus::Interrupted
                    | TurnEventStatus::Failed
                    | TurnEventStatus::Cancelled => {
                        let turn_id = turn_id_for_native_id_in_transaction(
                            &transaction,
                            conversation_id,
                            &event.native_turn_id,
                        )?;
                        if let Some(turn_id) = turn_id.as_deref() {
                            complete_turn_in_transaction(
                                &transaction,
                                turn_id,
                                terminal_state_for_event(event.status),
                                now,
                            )?;
                        }
                        turn_id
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
        };
        append_item_in_transaction(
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
                transaction.commit()?;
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
               harness_id, model_id, adapter_version, started_at, created_at \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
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
        transaction.execute(
            "UPDATE conversation_items SET turn_id = ?1 WHERE id = ?2",
            params![turn.id, turn.user_item_id],
        )?;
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
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let changed = guard.execute(
            "UPDATE conversation_turns SET terminal_state = ?1, completed_at = ?2, \
               entity_version = entity_version + 1 \
             WHERE id = ?3 AND terminal_state IS NULL",
            params![terminal_state.as_str(), now, turn_id],
        )?;
        if changed == 0 {
            let exists: bool = guard.query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_turns WHERE id = ?1)",
                params![turn_id],
                |row| row.get::<_, i64>(0).map(|found| found == 1),
            )?;
            if !exists {
                return Err(LedgerError::UnknownConversation);
            }
        }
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

    pub(crate) fn conversation_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let binding = guard
            .query_row(
                "SELECT id, thread_id, title, harness_id, native_session_id, \
                        selected_model_id, adapter_version, state, last_sequence, \
                        created_at, updated_at \
                 FROM conversations \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![conversation_id, user_id],
                binding_from_row,
            )
            .optional()?;
        Ok(binding)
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
                "SELECT user_id FROM conversations WHERE id = ?1 AND deleted_at IS NULL",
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
        Ok(Some(ThreadConversationRestore { binding, items }))
    }

    /// Every conversation in a thread, newest first. A thread may hold several
    /// conversations for the same harness, so this is not keyed by harness.
    pub(crate) fn thread_conversations(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<ConversationBinding>, LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let mut statement = guard.prepare(
            "SELECT id, thread_id, title, harness_id, native_session_id, \
                    selected_model_id, adapter_version, state, last_sequence, \
                    created_at, updated_at \
             FROM conversations \
             WHERE thread_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
             ORDER BY updated_at DESC",
        )?;
        let bindings = statement
            .query_map(params![thread_id, user_id], binding_from_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(bindings)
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
                    item.content_sha256, item.created_at \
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
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(items)
    }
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

fn complete_turn_in_transaction(
    transaction: &Transaction<'_>,
    turn_id: &str,
    state: TurnTerminalState,
    now: i64,
) -> Result<(), LedgerError> {
    let changed = transaction.execute(
        "UPDATE conversation_turns SET terminal_state = ?1, completed_at = ?2, \
           entity_version = entity_version + 1 \
         WHERE id = ?3 AND terminal_state IS NULL",
        params![state.as_str(), now, turn_id],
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

fn append_item_in_transaction(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
) -> Result<AppendOutcome, LedgerError> {
    validate_append_item(item)?;
    let conversation: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT user_id, thread_id, last_sequence FROM conversations \
             WHERE id = ?1 AND deleted_at IS NULL",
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

fn conversation_state_for_phase(phase: SessionPhase) -> ConversationState {
    match phase {
        SessionPhase::Creating => ConversationState::Creating,
        SessionPhase::Ready => ConversationState::Ready,
        SessionPhase::Working => ConversationState::Working,
        SessionPhase::Waiting => ConversationState::Waiting,
        SessionPhase::Idle => ConversationState::Idle,
        SessionPhase::Failed => ConversationState::Failed,
        SessionPhase::Closed => ConversationState::Closed,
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
        state: row.get(7)?,
        last_sequence: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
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
                text_content, payload_json, content_sha256, created_at \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
           AND sequence > ?3 \
         ORDER BY sequence \
         LIMIT ?4",
    )?;
    let items = statement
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
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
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
                text_content, payload_json, content_sha256, created_at \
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
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    items.reverse();
    Ok(items)
}

fn thread_last_active_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    let binding = connection
        .query_row(
            "SELECT c.id, c.thread_id, c.title, c.harness_id, c.native_session_id, \
                    c.selected_model_id, c.adapter_version, c.state, c.last_sequence, \
                    c.created_at, c.updated_at \
             FROM threads AS t \
             JOIN conversations AS c ON c.id = t.last_active_conversation_id \
             WHERE t.id = ?1 AND t.user_id = ?2 AND c.deleted_at IS NULL",
            params![thread_id, user_id],
            binding_from_row,
        )
        .optional()?;
    Ok(binding)
}
