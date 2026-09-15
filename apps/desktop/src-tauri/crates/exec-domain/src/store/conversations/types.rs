use serde::Serialize;

use crate::store::ledger::LedgerError;

/// What a conversation row says on its third line.
///
/// This is derived from durable evidence, never from a live process. A
/// conversation left in `working` by a crash has no open turn, so it reports
/// `Idle` rather than a state that outlived the process that owned it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationListActivity {
    Working,
    Preparing,
    NeedsAttention,
    Idle,
}

/// One compact row in the Conversations list.
///
/// Native session identities, binding counts, worktree paths, and transcript
/// statistics are deliberately absent: they are internal mechanics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationListItem {
    pub conversation_id: String,
    pub title: String,
    pub agent_id: Option<String>,
    /// The last-known human label for the agent. `None` means Exec has never
    /// seen this agent's catalog, and the UI says so instead of showing an id.
    pub agent_display_name: Option<String>,
    pub model_id: Option<String>,
    pub model_display_name: Option<String>,
    pub activity: ConversationListActivity,
    pub updated_at: i64,
    /// True for the conversation this worktree's durable restore pointer holds.
    pub is_active: bool,
}

/// One cursor-stable page of conversation metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationListPage {
    pub items: Vec<ConversationListItem>,
    /// Absent at the end of history. The value is opaque to the renderer and
    /// carries no authority: ownership is always re-derived from the caller.
    pub next_cursor: Option<String>,
}

/// One decoded keyset position in `(updated_at DESC, conversation_id DESC)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationCursor {
    pub(super) updated_at: i64,
    pub(super) conversation_id: String,
}

pub const CONVERSATION_PAGE_LIMIT: i64 = 50;
pub const AGENT_LABEL_KEY: &str = "";
const CURSOR_PREFIX: &str = "v1";
/// Conversation ids are UUIDs today. The bound only has to reject an obviously
/// malformed cursor before it reaches SQLite.
const CURSOR_ID_LIMIT: usize = 128;

impl ConversationCursor {
    pub fn encode(&self) -> String {
        format!(
            "{CURSOR_PREFIX}:{}:{}",
            self.updated_at, self.conversation_id
        )
    }

    /// Parse a renderer-supplied cursor. A malformed cursor is an error rather
    /// than a silent reset, so pagination cannot quietly repeat page one
    /// forever and hide the rest of a person's history.
    pub fn decode(value: &str) -> Result<Self, LedgerError> {
        let invalid = || LedgerError::InvalidEvent("conversation cursor is malformed".into());
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at: i64 = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let conversation_id = parts.next().ok_or_else(invalid)?;
        if conversation_id.is_empty() || conversation_id.len() > CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at,
            conversation_id: conversation_id.to_string(),
        })
    }
}

/// One durable Exec conversation, for the Agent sessions merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSessionConversationRow {
    pub conversation_id: String,
    pub thread_id: String,
    pub title: String,
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub updated_at: i64,
}

/// One agent or model label to remember.
#[derive(Debug, Clone, Copy)]
pub struct HarnessDisplayLabel<'a> {
    pub harness_id: &'a str,
    /// `None` labels the agent itself.
    pub model_id: Option<&'a str>,
    pub display_name: &'a str,
}
