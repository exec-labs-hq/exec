use serde::Serialize;

use super::{AppendItem, LedgerContentBlock};

/// One item as the UI replays it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LedgerItem {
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
pub struct LedgerTurn {
    pub id: String,
    pub user_item_id: String,
    pub ordinal: i64,
    pub lifecycle_state: Option<String>,
    pub terminal_state: Option<String>,
    pub terminal_assistant_contract: Option<String>,
    pub output_disposition: Option<String>,
    pub integrity_state: Option<String>,
    pub integrity_code: Option<String>,
    /// The specific fault that quarantined this turn, when one did. Refines the
    /// coarse `integrity_code`; see [`QuarantineDiagnostic`]. Content-free.
    pub integrity_category: Option<String>,
    /// The offending event's id, when the fault was attributable to one event.
    pub integrity_event_id: Option<String>,
    /// Bounded, content-free structural detail, interpreted by category.
    pub integrity_detail: Option<String>,
    pub settled_at: Option<i64>,
    pub completed_at: Option<i64>,
}

/// Why one binding was quarantined, as written to its open turn.
///
/// A quarantine is a rare, terminal event for a conversation, and it was
/// previously recorded only as a generic code with the specific reason logged
/// to a stderr no one keeps. This is the durable, queryable record that makes a
/// quarantine diagnosable after the fact. Every field is content-free by
/// construction: a stable category, an event id, and a bounded structural
/// detail. It carries no user or model text.
#[derive(Debug, Clone, Copy)]
pub struct QuarantineDiagnostic<'a> {
    /// Stable fault category, e.g. `event_persistence`, `event_sequence_gap`.
    /// Always a compile-time literal, so it can flow to the persistence-failure
    /// event, which is `&'static str` by contract.
    pub category: &'static str,
    /// The offending event's id, when the fault is attributable to one event.
    pub event_id: Option<&'a str>,
    /// Bounded, content-free structural detail, interpreted by `category`.
    pub detail: Option<&'a str>,
}

/// A conversation's durable binding, as the workspace needs it to restore.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationBinding {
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
use super::subagent_tasks::HarnessSubagentTask;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadConversationRestore {
    pub binding: ConversationBinding,
    pub items: Vec<LedgerItem>,
    pub turns: Vec<LedgerTurn>,
    pub tasks: Vec<HarnessSubagentTask>,
}

/// The minimal binding the native event path needs to resolve an event without
/// accepting identity data from the child process.
#[derive(Debug, Clone)]
pub struct HostConversation {
    pub(crate) user_id: String,
}

/// One task turn to open, at the boundary of the user item that started it.
#[derive(Debug, Clone)]
pub struct NewTurn<'a> {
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
pub struct BeginUserTurn<'a> {
    pub item: AppendItem<'a>,
    pub turn: NewTurn<'a>,
}

/// A private file attached to the user item that opens a turn.
///
/// The byte file is already durable when this reaches the ledger. This writer
/// commits its object row and user-item link in the same transaction as the
/// item and turn, so integrity scans never accept an untracked private file.
#[derive(Debug, Clone)]
pub struct NewUserAttachment<'a> {
    pub id: &'a str,
    pub link_id: &'a str,
    pub sha256: &'a str,
    pub byte_count: u64,
    pub media_type: &'a str,
    pub storage_path: &'a str,
}

/// One completed turn's execution evidence.
#[derive(Debug, Clone)]
pub struct NewTurnEvidence<'a> {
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
